/**
 * Subsamples (dwc:MaterialSample), e.g. a fin clip in a 2 mL tube, linked to
 * the specimen, lot or subsample they were taken from. Local-first like everything else: made
 * offline, uploaded by the subsample sync runner (./sync.ts).
 */
import { db as defaultDb, type LocalSubsample, type SpeciMapDB } from '../db/schema'

/** Common choices, offered as suggestions; any text is allowed. */
export const SAMPLE_TYPES = ['Fin clip', 'Muscle', 'Liver', 'Gill', 'Whole body', 'Scales', 'Otolith']
export const PRESERVATIONS = ['95% ethanol', 'RNAlater', 'Frozen −80 °C', 'Dry', 'DMSO buffer']

export interface NewSubsample {
  tagId: string
  parentTagId: string
  createdBy: string
  eventId: string | null
  sampleType: string
  preservation: string
  remarks: string
}

export async function createSubsample(input: NewSubsample, db: SpeciMapDB = defaultDb, now = new Date()) {
  const tagId = input.tagId
  const parent = input.parentTagId
  if (tagId === parent) throw new Error('A tag cannot be a subsample of itself')
  await db.transaction('rw', db.subsamples, db.events, db.records, db.boxes, async () => {
    if (await db.subsamples.get(tagId)) throw new Error('This tag is already a subsample')
    if (await db.events.get(tagId)) throw new Error('This tag is already a collecting event')
    if (await db.boxes.get(tagId)) throw new Error('This tag is already a box')
    if (await db.boxes.get(parent)) throw new Error('The source is a box, not a specimen')
    const captures = await db.records.where('tagId').equals(tagId).toArray()
    if (captures.some((r) => r.status !== 'draft')) throw new Error('This tag is already a specimen')
    if (await db.events.get(parent)) throw new Error('The source is a collecting event, not a specimen')
    if ((await subsampleSource(parent, db)) === tagId) throw new Error('The source was itself taken from this tag')
    const row: LocalSubsample = {
      tagId,
      parentTagId: parent,
      createdBy: input.createdBy,
      eventId: input.eventId,
      sampleType: input.sampleType.trim(),
      preservation: input.preservation.trim(),
      remarks: input.remarks.trim(),
      collectedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      status: 'queued',
      attempts: 0,
      nextAttemptAt: 0,
      lastError: null,
    }
    await db.subsamples.add(row)
  })
}

/**
 * The specimen or lot a tag's material came from, following subsamples of
 * subsamples (fin clip > DNA extract) up. A tag that isn't a subsample on
 * this device is its own source.
 */
export async function subsampleSource(tagId: string, db: SpeciMapDB = defaultDb): Promise<string> {
  const seen = new Set<string>()
  let tag = tagId
  while (!seen.has(tag)) {
    seen.add(tag)
    const s = await db.subsamples.get(tag)
    if (!s) return tag
    tag = s.parentTagId
  }
  return tag
}

/** Every subsample taken from these tags, including subsamples of subsamples. */
export async function subsamplesOf(tagIds: string[], db: SpeciMapDB = defaultDb): Promise<LocalSubsample[]> {
  const out = new Map<string, LocalSubsample>()
  for (let from = tagIds; from.length; ) {
    const next = (await db.subsamples.where('parentTagId').anyOf(from).toArray()).filter((s) => !out.has(s.tagId))
    for (const s of next) out.set(s.tagId, s)
    from = next.map((s) => s.tagId)
  }
  return [...out.values()]
}

type Editable = Pick<LocalSubsample, 'sampleType' | 'preservation' | 'remarks'>

export async function updateSubsample(tagId: string, changes: Partial<Editable>, db: SpeciMapDB = defaultDb) {
  await db.transaction('rw', db.subsamples, async () => {
    const s = await db.subsamples.get(tagId)
    if (!s) throw new Error('Subsample no longer exists')
    await db.subsamples.update(tagId, {
      ...changes,
      updatedAt: new Date().toISOString(),
      ...(s.status === 'syncing' ? {} : { status: 'queued', attempts: 0, nextAttemptAt: 0, lastError: null }),
    })
  })
}

/** "Fin clip, 95% ethanol" */
export function describeSubsample(s: Pick<LocalSubsample, 'sampleType' | 'preservation'>): string {
  return [s.sampleType, s.preservation].filter(Boolean).join(', ') || 'Subsample'
}
