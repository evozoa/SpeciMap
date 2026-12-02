/**
 * Where, when and in which event a specimen was collected.
 *
 * A fish sorted out of a lot is often first scanned in the lab, so its own
 * capture says where it was sorted, not where it was caught. Its collecting
 * data come from the top of its lot chain (parentTagId): the first capture
 * and the event of the lot that was collected in the field. The event is
 * never taken from lower down: that could be whichever event was active on
 * the phone while sorting.
 */
import { db as defaultDb, type LocalRecord, type SpeciMapDB } from '../db/schema'
import { specimenView, type SpecimenView } from './view'

export type CollectingOrigin =
  | {
      known: true
      /** The tag collected in the field: the specimen itself if not sorted from a lot. */
      tagId: string
      /** The capture holding the collecting place and time. */
      first: LocalRecord
      eventId: string | undefined
    }
  | {
      known: false
      /** Why: a lot in the chain isn't on this device, or the links form a loop. */
      reason: 'missing' | 'loop'
      tagId: string
    }

/** The event of a tag's earliest capture made in one. */
export function eventIdOf(v: Pick<SpecimenView, 'captures'>): string | undefined {
  return v.captures.find((r) => r.eventId)?.eventId
}

export async function collectingOrigin(v: SpecimenView, db: SpeciMapDB = defaultDb): Promise<CollectingOrigin> {
  const seen = new Set([v.tagId])
  let top = v
  while (top.parentTagId) {
    const tagId = top.parentTagId
    if (seen.has(tagId)) return { known: false, reason: 'loop', tagId }
    seen.add(tagId)
    const captures = (await db.records.where('tagId').equals(tagId).toArray()).filter((r) => r.status !== 'draft')
    if (!captures.length) return { known: false, reason: 'missing', tagId }
    top = specimenView(captures, await db.specimens.get(tagId))
  }
  return { known: true, tagId: top.tagId, first: top.first, eventId: eventIdOf(top) }
}
