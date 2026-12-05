/**
 * SyncTransport backed by Supabase. Every operation is idempotent:
 * - tags insert with ignoreDuplicates (ON CONFLICT DO NOTHING)
 * - specimen / photo rows upsert on their client-generated UUID PKs
 * - photo uploads overwrite a deterministic storage path
 */
import { PHOTO_BUCKET, supabase } from '../lib/supabase'
import type { LocalPhoto, LocalRecord } from '../db/schema'
import { TerminalSyncError, type SyncTransport } from './engine'
import type { RemoteSpecimen } from './pull'
import { compositionRow, identificationRow, type RemoteMaterialEntity, type SpecimenTransport } from '../specimens/store'
import { specimenKind } from '../specimens/view'
import { db } from '../db/schema'
import { eventRow, type EventTransport, type RemoteEvent } from '../events/sync'
import { isConfirmed } from '../outings/sync'
import { cacheFormats } from '../tags/rank'
import { boxRow, placementRow, type BoxTransport, type RemoteBox, type RemotePlacement } from '../boxes/sync'
import { scanRow, type RemoteScan, type ScanTransport } from '../scans/sync'
import { subsampleRow, type RemoteSubsample, type SubsampleTransport } from '../subsamples/sync'

function photoPath(record: LocalRecord, photo: LocalPhoto): string {
  if (photo.storagePath) return photo.storagePath
  return `${record.collectorId}/${record.id}/${photo.id}.jpg`
}

/**
 * Postgres error codes that will not fix themselves by retrying:
 * 42501 = insufficient_privilege (RLS denial), 23503 = foreign key,
 * 23514 = check constraint, 22xxx = data exceptions.
 */
function classify(error: { message: string; code?: string }): Error {
  const code = error.code ?? ''
  if (code === '42501' || code.startsWith('23') || code.startsWith('22')) {
    return new TerminalSyncError(`${code}: ${error.message}`)
  }
  return new Error(error.message)
}

export const supabaseTransport: SyncTransport = {
  async ensureTag(tagId) {
    const { error } = await supabase
      .from('tags')
      .upsert({ id: tagId }, { onConflict: 'id', ignoreDuplicates: true })
    if (error) throw classify(error)
  },

  async ensureEvent(eventId) {
    const e = await db.events.get(eventId)
    if (!e) return // pulled capture of an event this device doesn't have
    if (e.status === 'synced') return // also: a teammate's notes aren't ours to send
    await eventTransport.upsertEvent(e)
  },

  async upsertSpecimen(record) {
    const { error } = await supabase.from('specimens').upsert(
      {
        id: record.id,
        tag_id: record.tagId,
        collector_id: record.collectorId,
        lat: record.lat,
        lng: record.lng,
        gps_accuracy_m: record.gpsAccuracyM,
        location_adjusted: record.locationAdjusted,
        captured_at: record.capturedAt,
        notes: record.notes || null,
        event_id: record.eventId ?? null,
        species: record.species?.trim() || null,
        identified_at: record.species?.trim() ? (record.identifiedAt ?? record.capturedAt) : null,
        taxon_id: record.taxon?.id ?? null,
        taxon_name: record.taxon?.name ?? null,
        taxon_rank: record.taxon?.rank ?? null,
        inat_observation_id: record.inat?.observationId ?? null,
        focus_score: record.focusScore,
        client_meta: record.clientMeta,
      },
      { onConflict: 'id' },
    )
    if (error) throw classify(error)
  },

  async uploadPhoto(record, photo) {
    if (!photo.blob) throw new TerminalSyncError('Photo has no local image data')
    const { error } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(photoPath(record, photo), photo.blob, {
        contentType: 'image/jpeg',
        upsert: true,
      })
    if (error) throw classify(error)
  },

  async upsertPhotoRow(record, photo) {
    const { error } = await supabase.from('specimen_photos').upsert(
      {
        id: photo.id,
        specimen_id: record.id,
        storage_path: photoPath(record, photo),
        width: photo.width,
        height: photo.height,
        bytes: photo.bytes,
      },
      { onConflict: 'id' },
    )
    if (error) throw classify(error)
  },
}

const PAGE_SIZE = 1000

export const eventTransport: EventTransport = {
  async upsertEvent(e) {
    const row = eventRow(e)
    if (e.parentEventId) {
      const outing = await db.outings.get(e.parentEventId)
      // Not on the team yet: upload the notes now, link them once we are.
      if (!isConfirmed(outing)) row.parent_event_id = null
      // Our own new outing has to be there first.
      const parent = outing?.status === 'owner' ? await db.events.get(outing.id) : undefined
      if (parent && parent.status !== 'synced') await eventTransport.upsertEvent(parent)
    }
    const { error } = await supabase.from('events').upsert(row, { onConflict: 'id' })
    if (error) throw classify(error)
    const own = e.isOuting ? await db.outings.get(e.id) : undefined
    if (own?.status === 'owner') {
      // Only the first time: the server changes the code when someone is removed.
      const { error: err } = await supabase.from('outing_settings').upsert(
        { event_id: e.id, code: own.code, nearby: own.nearby, radius_m: own.radiusM, join_until: own.joinUntil },
        { onConflict: 'event_id', ignoreDuplicates: true },
      )
      if (err) throw classify(err)
    }
  },

  async uploadPhoto(e, p) {
    if (!p.blob) throw new TerminalSyncError('Photo has no local image data')
    const path = p.storagePath ?? `${e.createdBy}/events/${e.id}/${p.id}.jpg`
    const { error } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(path, p.blob, { contentType: 'image/jpeg', upsert: true })
    if (error) throw classify(error)
  },

  async upsertPhotoRow(e, p) {
    const { error } = await supabase.from('event_photos').upsert(
      {
        id: p.id,
        event_id: e.id,
        storage_path: p.storagePath ?? `${e.createdBy}/events/${e.id}/${p.id}.jpg`,
        width: p.width,
        height: p.height,
        bytes: p.bytes,
      },
      { onConflict: 'id' },
    )
    if (error) throw classify(error)
  },

  async fetchAll() {
    const all: RemoteEvent[] = []
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('events')
        .select('*, event_photos (id, storage_path, width, height, bytes)')
        .order('id')
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      all.push(...(data as RemoteEvent[]))
      if (data.length < PAGE_SIZE) return all
    }
  },
}

export const subsampleTransport: SubsampleTransport = {
  async upsert(s) {
    // Both tags must exist server-side; offline-printed or unregistered tags
    // take the same orphan-tag path as captures.
    const { error: tagErr } = await supabase
      .from('tags')
      .upsert([{ id: s.tagId }, { id: s.parentTagId }], { onConflict: 'id', ignoreDuplicates: true })
    if (tagErr) throw classify(tagErr)
    if (s.eventId) {
      const e = await db.events.get(s.eventId)
      if (e) await eventTransport.upsertEvent(e)
    }
    const { error } = await supabase
      .from('material_samples')
      .upsert(subsampleRow(s), { onConflict: 'tag_id' })
    if (error) throw classify(error)
  },

  async fetchAll() {
    const all: RemoteSubsample[] = []
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('material_samples')
        .select(
          'tag_id, parent_tag_id, created_by, event_id, sample_type, preservation, remarks, collected_at, updated_at, catalog_number, custodian_user, custodian_org, visibility, generalize_public',
        )
        .order('tag_id')
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      all.push(...(data as RemoteSubsample[]))
      if (data.length < PAGE_SIZE) return all
    }
  },
}

export const scanTransport: ScanTransport = {
  async upsert(s) {
    if (s.deleted) {
      const { error } = await supabase.from('tag_scans').delete().eq('id', s.id)
      if (error) throw classify(error)
      return
    }
    const { error: tagErr } = await supabase
      .from('tags')
      .upsert({ id: s.tagId }, { onConflict: 'id', ignoreDuplicates: true })
    if (tagErr) throw classify(tagErr)
    const { error } = await supabase.from('tag_scans').upsert(scanRow(s), { onConflict: 'id' })
    if (error) throw classify(error)
  },

  async fetchAll() {
    const all: RemoteScan[] = []
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('tag_scans')
        .select('id, tag_id, scanned_by, scanned_at, lat, lng, gps_accuracy_m, place, updated_at')
        .order('id')
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      all.push(...(data as RemoteScan[]))
      if (data.length < PAGE_SIZE) return all
    }
  },
}

async function fetchPaged<T>(table: string, columns: string, order: string): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from(table).select(columns).order(order).range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    all.push(...(data as T[]))
    if (data.length < PAGE_SIZE) return all
  }
}

export const boxTransport: BoxTransport = {
  async upsertBox(b) {
    const { error: tagErr } = await supabase.from('tags').upsert({ id: b.tagId }, { onConflict: 'id', ignoreDuplicates: true })
    if (tagErr) throw classify(tagErr)
    const { error } = await supabase.from('containers').upsert(boxRow(b), { onConflict: 'tag_id' })
    if (error) throw classify(error)
  },
  fetchBoxes: () =>
    fetchPaged<RemoteBox>('containers', 'tag_id, size, label, capacity, created_by, updated_at, custodian_user, custodian_org, visibility, generalize_public', 'tag_id'),
  async upsertPlacement(p) {
    if (p.deleted) {
      // Only if it's still in that box (it may have moved on another phone).
      const { error } = await supabase.from('container_items').delete().eq('item_tag', p.itemTagId).eq('box_tag', p.boxTagId)
      if (error) throw classify(error)
      return
    }
    const { error: tagErr } = await supabase.from('tags').upsert({ id: p.itemTagId }, { onConflict: 'id', ignoreDuplicates: true })
    if (tagErr) throw classify(tagErr)
    const { error } = await supabase.from('container_items').upsert(placementRow(p), { onConflict: 'item_tag' })
    if (error) throw classify(error)
  },
  fetchPlacements: () => fetchPaged<RemotePlacement>('container_items', 'item_tag, box_tag, position, placed_by, placed_at, updated_at', 'item_tag'),
}

/** The printed format of a tag (from its batch), or null if unknown. */
export async function fetchTagFormat(tagId: string): Promise<{ batchId: string | null; seq: number | null; format: string | null } | null> {
  const { data, error } = await supabase
    .from('tags')
    .select('batch_id, seq, tag_batches (format)')
    .eq('id', tagId)
    .maybeSingle()
  if (error || !data) return null
  const batch = data.tag_batches as unknown as { format: string } | { format: string }[] | null
  const format = Array.isArray(batch) ? (batch[0]?.format ?? null) : (batch?.format ?? null)
  return { batchId: data.batch_id, seq: data.seq, format }
}

/**
 * Remember which of the user's printed tags are tubes and field sheets, so
 * they are recognized offline though printed from a computer. Other tags go
 * straight to the camera and needn't be known.
 */
export async function pullPrintedFormats(userId: string): Promise<void> {
  const { data: batches, error } = await supabase
    .from('tag_batches')
    .select('id, format')
    .eq('created_by', userId)
    .in('format', ['insert_2ml', 'fieldsheet', 'edna'])
  if (error) throw new Error(error.message)
  const done = ((await db.meta.get('printedBatches'))?.value as string[] | undefined) ?? []
  for (const b of (batches ?? []).filter((b) => !done.includes(b.id))) {
    let count = 0
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase.from('tags').select('id, seq').eq('batch_id', b.id).order('id').range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      await cacheFormats(data.map((t) => ({ id: t.id, batchId: b.id, seq: t.seq, format: b.format })))
      count += data.length
      if (data.length < PAGE_SIZE) break
    }
    // Still being printed if it has no tags yet: look again next time.
    if (count) {
      done.push(b.id)
      await db.meta.put({ key: 'printedBatches', value: done })
    }
  }
}

/** Who printed a tag, if known. Printers can always see what is recorded on it. */
export async function printerOf(tagId: string): Promise<{ id: string; name: string } | null> {
  const { data } = await supabase.from('tags').select('tag_batches (created_by)').eq('id', tagId).maybeSingle()
  const batch = data?.tag_batches as unknown as { created_by: string | null } | { created_by: string | null }[] | null
  const id = (Array.isArray(batch) ? batch[0] : batch)?.created_by
  if (!id) return null
  const { data: p } = await supabase.from('profiles').select('display_name').eq('id', id).maybeSingle()
  return { id, name: p?.display_name?.trim() || 'Another SpeciMap user' }
}

export const specimenTransport: SpecimenTransport = {
  async update(s) {
    const { data, error } = await supabase
      .from('material_entities')
      .update({
        individual_count: s.individualCount,
        confirmed_capture_ids: s.confirmedCaptureIds,
        kind: specimenKind(s),
        composition: compositionRow(s.composition),
        parent_tag_id: s.parentTagId ?? null,
        // Undefined: this phone never had it, so it mustn't clear it.
        ...(s.volumeMl !== undefined ? { volume_filtered_ml: s.volumeMl } : {}),
        ...(s.determination ? { identification: identificationRow(s.determination) } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('tag_id', s.tagId)
      .select('tag_id')
    if (error) throw new Error(error.message)
    return (data?.length ?? 0) > 0
  },

  async fetchAll() {
    const all: RemoteMaterialEntity[] = []
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('material_entities')
        .select(
          'tag_id, individual_count, confirmed_capture_ids, kind, composition, parent_tag_id, identification, volume_filtered_ml, catalog_number, custodian_user, custodian_org, visibility, generalize_public',
        )
        .order('tag_id')
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      all.push(...(data as RemoteMaterialEntity[]))
      if (data.length < PAGE_SIZE) return all
    }
  },
}

/**
 * Fetch every specimen of the signed-in collector (RLS scopes to their own).
 * Paged, because the pull deletes synced local records missing from this
 * list: it must be complete, never a server-capped first page.
 */
export async function fetchRemoteSpecimens(): Promise<RemoteSpecimen[]> {
  const all: RemoteSpecimen[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('specimens')
      .select(
        'id, tag_id, collector_id, lat, lng, gps_accuracy_m, location_adjusted, captured_at, notes, species, identified_at, event_id, taxon_id, taxon_name, taxon_rank, inat_observation_id, focus_score, client_meta, specimen_photos (id, storage_path, width, height, bytes)',
      )
      .order('id')
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    all.push(...(data as RemoteSpecimen[]))
    if (data.length < PAGE_SIZE) return all
  }
}
