/**
 * Builds the museum submission package: a zip with the Darwin Core tables,
 * the photos named by tag ID, and a README explaining both.
 */
import { zip, strToU8, type AsyncZippable } from 'fflate'
import { db, type LocalEventPhoto, type LocalPhoto } from '../db/schema'
import { lotBalance, sortedFrom } from '../specimens/lots'
import { collectingOrigin } from '../specimens/origin'
import { withOuting } from '../outings/store'
import { subsampleSource, subsamplesOf } from '../subsamples/store'
import type { SpecimenView } from '../specimens/view'
import { formatTagId } from '../lib/tagid'
import { INAT_API } from '../inat/auth'
import { isFullRes } from '../lib/image'
import { supabase } from '../lib/supabase'
import { loadPhotoBlob } from '../lib/photoUrl'
import { describeStorage, placementOf } from '../boxes/store'
import type { ExportPrefs } from '../lib/prefs'
import {
  EVENT_COLUMNS,
  FILTER_COLUMNS,
  filterRow,
  MEASUREMENT_COLUMNS,
  measurementRows,
  eventExportRow,
  MULTIMEDIA_COLUMNS,
  LOCATION_CHECK_COLUMNS,
  OCCURRENCE_COLUMNS,
  RELATIONSHIP_COLUMNS,
  SUBSAMPLE_COLUMNS,
  classificationFrom,
  fieldNotesFileName,
  locationCheckRow,
  multimediaRows,
  occurrenceRows,
  photoFileName,
  subsampleExportRow,
  toCsv,
  type Classification,
  type ExportItem,
} from './dwc'

const BOM = '﻿' // so Excel opens the CSV as UTF-8

/** Kingdom-to-genus for each taxon id; empty when iNaturalist is unreachable. */
export async function fetchClassifications(ids: number[]): Promise<Map<number, Classification>> {
  const out = new Map<number, Classification>()
  const unique = [...new Set(ids)]
  for (let i = 0; i < unique.length; i += 30) {
    const batch = unique.slice(i, i + 30)
    const res = await fetch(`${INAT_API}/taxa/${batch.join(',')}`)
    if (!res.ok) throw new Error(`iNaturalist taxa lookup failed (${res.status})`)
    const { results } = (await res.json()) as {
      results: { id: number; name: string; rank: string; ancestors?: { rank: string; name: string }[] }[]
    }
    for (const t of results) {
      out.set(t.id, classificationFrom([...(t.ancestors ?? []), { rank: t.rank, name: t.name }]))
    }
  }
  return out
}

export interface PackageResult {
  blob: Blob
  fileName: string
  warnings: string[]
}

/** A specimen's photos, in capture order. */
async function specimenPhotos(v: SpecimenView): Promise<LocalPhoto[]> {
  const order = new Map(v.captures.map((r, i) => [r.id, i]))
  const photos = await db.photos.where('recordId').anyOf([...order.keys()]).toArray()
  return photos.sort((a, b) => order.get(a.recordId)! - order.get(b.recordId)! || a.id.localeCompare(b.id))
}

/** Names of the people met on shared events, to credit them (not oneself). */
async function teammateNames(userId: string | undefined, specimens: SpecimenView[]): Promise<Map<string, string>> {
  const people = await db.outingPeople.toArray()
  const names = new Map(people.filter((p) => p.userId !== userId && p.name).map((p) => [p.userId, p.name]))
  // Others whose records reached us by a transfer: never credit the exporter.
  const ids = specimens.flatMap((v) => [...v.captures.map((r) => r.collectorId), ...(v.identification ? [v.identification.collectorId] : [])])
  const unknown = userId ? [...new Set(ids)].filter((id) => id !== userId && !names.has(id)) : []
  for (let i = 0; i < unknown.length; i += 100) {
    const part = unknown.slice(i, i + 100)
    const { data } = await supabase.from('profiles').select('id, display_name').in('id', part)
    const found = new Map((data ?? []).map((p) => [p.id as string, (p.display_name as string | null)?.trim()]))
    for (const id of part) names.set(id, found.get(id) || 'Unknown')
  }
  return names
}

async function itemsFor(
  specimens: SpecimenView[],
  withPhotos: boolean,
  warnings: string[],
  names: Map<string, string>,
): Promise<{ items: ExportItem[]; fieldNotes: Map<string, LocalEventPhoto[]> }> {
  let classes = new Map<number, Classification>()
  const taxonIds = specimens.flatMap((v) => [
    ...(v.taxon ? [v.taxon.id] : []),
    ...v.composition.flatMap((p) => (p.taxon ? [p.taxon.id] : [])),
  ])
  if (taxonIds.length) {
    try {
      classes = await fetchClassifications(taxonIds)
    } catch {
      warnings.push('Offline: kingdom-to-genus columns are blank. Export again when online to fill them.')
    }
  }
  const origins = new Map(await Promise.all(specimens.map(async (v) => [v.tagId, await collectingOrigin(v)] as const)))
  for (const [tagId, o] of origins) {
    if (o.known) continue
    const why =
      o.reason === 'loop'
        ? `its source lots form a loop at ${formatTagId(o.tagId)}`
        : `its source lot ${formatTagId(o.tagId)} is not on this device`
    warnings.push(`${formatTagId(tagId)}: collecting date, place and event are blank because ${why}.`)
  }
  const eventOf = (v: SpecimenView) => {
    const o = origins.get(v.tagId)
    return o?.known ? o.eventId : undefined
  }
  const eventIds = [...new Set(specimens.map(eventOf).filter((id): id is string => !!id))]
  const found = (await db.events.bulkGet(eventIds)).filter((e) => !!e)
  const parents = new Map(
    (await db.events.bulkGet(found.flatMap((e) => e.parentEventId ?? []))).filter((e) => !!e).map((e) => [e.id, e]),
  )
  // Place and method left blank in someone's notes come from the shared event.
  const events = new Map(found.map((e) => [e.id, withOuting(e, parents.get(e.parentEventId ?? ''))]))
  const fieldNotes = new Map<string, LocalEventPhoto[]>()
  if (withPhotos) {
    for (const id of eventIds) {
      fieldNotes.set(id, (await db.eventPhotos.where('eventId').equals(id).toArray()).sort((a, b) => a.id.localeCompare(b.id)))
    }
  }
  const items: ExportItem[] = []
  for (const v of specimens) {
    const photos = withPhotos
      ? (await specimenPhotos(v)).map((p, i) => ({
          fileName: photoFileName(v.tagId, i),
          width: p.width,
          height: p.height,
          fullRes: isFullRes(p),
          creator: names.get(v.captures.find((r) => r.id === p.recordId)?.collectorId ?? ''),
        }))
      : []
    const evId = eventOf(v)
    // Lots linked in a loop would each subtract the other and both vanish.
    const o = origins.get(v.tagId)
    const looped = o && !o.known && o.reason === 'loop'
    const balance = v.kind === 'individual' || looped ? undefined : lotBalance(v, await sortedFrom(v.tagId))
    for (const u of balance?.unmatched ?? []) {
      warnings.push(
        `${formatTagId(u.tagId)}: sorted out of lot ${formatTagId(v.tagId)}, but its species isn't on that lot's list, so it may be counted in both.`,
      )
    }
    if (balance?.overdrawn) {
      warnings.push(`${formatTagId(v.tagId)}: more individuals were sorted out of this lot than it was recorded as holding. Check its count.`)
    }
    items.push({
      specimen: v,
      origin: origins.get(v.tagId),
      balance,
      photos,
      classification: v.taxon ? classes.get(v.taxon.id) : undefined,
      partClassifications: v.composition.map((p) => (p.taxon ? classes.get(p.taxon.id) : undefined)),
      event: evId ? events.get(evId) : undefined,
      collector: names.get((o?.known ? o.first : v.first).collectorId),
      identifier: names.get(v.identification?.collectorId ?? ''),
      fieldNotes: evId ? (fieldNotes.get(evId) ?? []).map((_, i) => fieldNotesFileName(evId, i)) : [],
    })
  }
  return { items, fieldNotes }
}

export function readme(prefs: ExportPrefs, count: number, photoCount: number): string {
  return `SpeciMap Darwin Core export
Created ${new Date().toISOString()} with SpeciMap (https://specimap.org)

${count} specimen(s), ${photoCount} image(s).

occurrence.csv   One row per specimen (Darwin Core terms), with the terms of
                 its collecting event (dwc:Event).
events.csv       One row per collecting event, shared (parent) events included.
                 A planned event's surveyed line or area is in footprintWKT, and
                 its surveyed width in dynamicProperties.
measurements.csv  One row per answer in the electronic field notes
                 (dwc:MeasurementOrFact), linked by eventID, in the unit it was
                 recorded in. A range has two rows. "Not assessed" is in
                 measurementRemarks; a prompt left blank has no row.
multimedia.csv   One row per specimen photo, linked by occurrenceID.
edna_filters.csv  One row per eDNA filter: when and where it was taken. The
                 volume filtered is sampleSizeValue, in mL (blank if not
                 recorded). The
                 photos in associatedMedia show the manufacturer's serial
                 number. Filters have no row in occurrence.csv.
subsamples.csv   One row per subsample (e.g. a fin clip in a 2 mL tube),
                 linked to its specimen by materialEntityID and occurrenceID
                 (blank for a subsample of a lot with no single occurrence).
relationships.csv  What each item came from (dwc:ResourceRelationship):
                 "sorted from" a lot, or "subsample of" a specimen, lot or
                 other subsample.
storage.csv      Where each specimen and subsample is kept: its container
                 (SpeciMap tag), position, and the full path (box, rack,
                 shelf).
location_checks.csv  One row per later scan of a specimen's or subsample's
                 tag (e.g. on a museum shelf): when and where it was seen.
photos/          Specimen photos, named <vial tag>_<n>.jpg.
fieldnotes/      Photos of the completed field sheets (see fieldNotes).

Identifiers
  occurrenceID       https://specimap.org/specimen/<vial tag>
  materialEntityID   The QR tag on the specimen vial, as SpeciMap:<tag>
                     (printed on the tag as e.g. 7Q4M-K2XR-C). Repeated in
                     otherCatalogNumbers.
  materialSampleID   The QR tag on a subsample's tube, as SpeciMap:<tag>.
  eventID            https://specimap.org/event/<field sheet tag>
  parentEventID      The shared event, when several collectors worked together
                     and each kept their own field notes (eventID).
  fieldNumber        The collector's field number for the event.
  catalogNumber      The holding collection's number, once it has accepted
                     custody in SpeciMap (blank until then).
  Mixed lots         One tag on a jar of several species: one row per
                     species, occurrenceID <specimen URL>#<n>, sharing the
                     lot's materialEntityID.

Notes
  basisOfRecord is ${prefs.basisOfRecord}${prefs.basisOfRecord === 'HumanObservation' ? ' (photo voucher; preparations = photograph)' : ''}.
  materialEntityRemarks gives the rank: mixed lot (several species), sorted
  lot (several of one species) or individual; and the lot it came from.
  individualCount of a lot is what is left in it: specimens sorted out under
  their own tags have their own rows and are not counted twice. A lot that
  was sorted out completely has no occurrence row (see relationships.csv).
  Coordinates are WGS84 from the phone GPS at the specimen's first capture;
  coordinateUncertaintyInMeters is the GPS accuracy reported by the phone.
  Specimens sorted out of a lot have the lot's collecting date, place and
  event, not those of the sorting (see georeferenceRemarks); these are blank
  if the lot's record was not available.
  Locality, county, stateProvince and countryCode come from the event, as
  entered by the collector (blank for specimens recorded without an event).
  eventDate is local time with its UTC offset; an interval (start/end) when
  the event was ended in SpeciMap.
  scientificName is the collector's identification. taxonID links the
  matching iNaturalist taxon where one was confirmed; the higher
  classification (kingdom to genus) comes from iNaturalist. taxonRemarks
  notes unmatched names and disagreeing identifications.
  Photos are licensed ${prefs.license} (see multimedia.csv).
`
}

export async function buildPackage(
  specimens: SpecimenView[],
  prefs: ExportPrefs,
  {
    withPhotos = true,
    onProgress,
    userId,
  }: { withPhotos?: boolean; onProgress?: (done: number, total: number) => void; userId?: string } = {},
): Promise<PackageResult> {
  const warnings: string[] = []
  const names = await teammateNames(userId, specimens)
  const { items, fieldNotes } = await itemsFor(specimens, withPhotos, warnings, names)
  const occurrence = toCsv(OCCURRENCE_COLUMNS, items.flatMap((it) => occurrenceRows(it, prefs)))
  const multimedia = toCsv(MULTIMEDIA_COLUMNS, items.flatMap((it) => multimediaRows(it, prefs)))
  const stamp = new Date().toISOString().slice(0, 10)

  const filters = items.filter((it) => it.specimen.kind === 'edna_filter')

  if (!withPhotos) {
    if (filters.length) warnings.push(`${filters.length} eDNA filter(s) are not in this table, which lists organisms. Export the full package to include them.`)
    return {
      blob: new Blob([BOM + occurrence], { type: 'text/csv' }),
      fileName: `specimap-dwc-${stamp}.csv`,
      warnings,
    }
  }

  const subsamples = (await subsamplesOf(specimens.map((v) => v.tagId))).sort(
    (a, b) => a.parentTagId.localeCompare(b.parentTagId) || a.collectedAt.localeCompare(b.collectedAt),
  )
  // A subsample names its source's occurrence when there is exactly one.
  const single = new Map(
    items.map((it) => {
      const rows = occurrenceRows(it, prefs)
      return [it.specimen.tagId, rows.length === 1 ? rows[0].occurrenceID : ''] as const
    }),
  )
  const subsampleRows = await Promise.all(
    subsamples.map(async (s) => {
      const tagId = await subsampleSource(s.tagId)
      return subsampleExportRow(s, prefs, { tagId, occurrenceID: single.get(tagId) ?? '' }, undefined, names.get(s.createdBy))
    }),
  )
  const link = (from: string, how: string, to: string) => ({
    resourceID: `SpeciMap:${from}`,
    relationshipOfResource: how,
    relatedResourceID: `SpeciMap:${to}`,
  })
  const links = [
    ...specimens.flatMap((v) => (v.parentTagId ? [link(v.tagId, 'sorted from', v.parentTagId)] : [])),
    ...subsamples.map((s) => link(s.tagId, 'subsample of', s.parentTagId)),
  ]
  const files: AsyncZippable = {
    'occurrence.csv': strToU8(BOM + occurrence),
    'multimedia.csv': strToU8(BOM + multimedia),
    'subsamples.csv': strToU8(BOM + toCsv(SUBSAMPLE_COLUMNS, subsampleRows)),
  }
  if (filters.length) files['edna_filters.csv'] = strToU8(BOM + toCsv(FILTER_COLUMNS, filters.map((it) => filterRow(it, prefs))))
  const used = new Set([...items.flatMap((it) => it.event?.id ?? []), ...subsamples.flatMap((s) => s.eventId ?? [])])
  const own = (await db.events.bulkGet([...used])).filter((e) => !!e)
  const shared = (await db.events.bulkGet([...new Set(own.flatMap((e) => e.parentEventId ?? []))])).filter((e) => !!e)
  if (own.length) files['events.csv'] = strToU8(BOM + toCsv(EVENT_COLUMNS, [...shared, ...own].map((e) => eventExportRow(e, undefined, own.filter((x) => x.parentEventId === e.id)))))
  const measured = own.flatMap((e) => measurementRows(e, e.recordedBy || names.get(e.createdBy) || prefs.recordedBy.trim()))
  if (measured.length) files['measurements.csv'] = strToU8(BOM + toCsv(MEASUREMENT_COLUMNS, measured))
  if (links.length) files['relationships.csv'] = strToU8(BOM + toCsv(RELATIONSHIP_COLUMNS, links))
  const checkedTags = [...specimens.map((v) => v.tagId), ...subsamples.map((s) => s.tagId)]
  const checks = (await db.scans.where('tagId').anyOf(checkedTags).toArray())
    .filter((s) => !s.deleted)
    .sort((a, b) => a.tagId.localeCompare(b.tagId) || a.scannedAt.localeCompare(b.scannedAt))
  const stored: string[][] = []
  for (const tag of checkedTags) {
    const p = await placementOf(tag)
    if (p) stored.push([`SpeciMap:${tag}`, `SpeciMap:${p.boxTagId}`, p.position, await describeStorage(tag)])
  }
  if (stored.length) {
    const cols = ['materialEntityID', 'containerID', 'position', 'storageLocation'] as const
    files['storage.csv'] = strToU8(
      BOM + toCsv(cols, stored.map(([a, b, c, d]) => ({ materialEntityID: a, containerID: b, position: c, storageLocation: d }))),
    )
  }
  if (checks.length) {
    files['location_checks.csv'] = strToU8(BOM + toCsv(LOCATION_CHECK_COLUMNS, checks.map((s) => locationCheckRow(s))))
  }
  const total =
    items.reduce((n, it) => n + it.photos.length, 0) +
    [...fieldNotes.values()].reduce((n, ps) => n + ps.length, 0)
  let done = 0
  for (const [evId, sheetPhotos] of fieldNotes) {
    for (const [i, p] of sheetPhotos.entries()) {
      const name = fieldNotesFileName(evId, i)
      try {
        files[name] = [new Uint8Array(await (await loadPhotoBlob(p as unknown as LocalPhoto)).arrayBuffer()), { level: 0 }]
      } catch (e) {
        warnings.push(`${name}: ${e instanceof Error ? e.message : String(e)}`)
      }
      onProgress?.(++done, total)
    }
  }
  for (const { specimen, photos } of items) {
    const local = await specimenPhotos(specimen)
    for (const [i, p] of local.entries()) {
      try {
        const bytes = new Uint8Array(await (await loadPhotoBlob(p)).arrayBuffer())
        files[`photos/${photos[i].fileName}`] = [bytes, { level: 0 }] // JPEGs don't compress
      } catch (e) {
        warnings.push(`${photos[i].fileName}: ${e instanceof Error ? e.message : String(e)}`)
      }
      onProgress?.(++done, total)
    }
  }
  files['README.txt'] = strToU8(readme(prefs, items.length, total))

  const data = await new Promise<Uint8Array>((resolve, reject) =>
    zip(files, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))),
  )
  return {
    blob: new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    fileName: `specimap-dwc-${stamp}.zip`,
    warnings,
  }
}
