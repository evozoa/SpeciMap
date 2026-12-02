/**
 * What is left in a lot once specimens have been sorted out of it. Lot counts
 * stay as collected; the rest is worked out here, so a fish with its own tag
 * is never counted both on its own and in its lot.
 */
import { db as defaultDb, type LotPart, type SpeciMapDB } from '../db/schema'
import { buildSpecimens, type SpecimenView } from './view'

export interface LotBalance {
  /**
   * Left in the lot, per species: in the order of `composition` for a mixed
   * lot that lists its species, otherwise a single number.
   */
  remaining: number[]
  sortedOut: number
  /** Sorted out, but naming no species on the lot's list: not subtracted. */
  unmatched: SpecimenView[]
  /** More were sorted out than the lot was recorded as holding. */
  overdrawn: boolean
}

/** Recorded specimens sorted directly out of a lot. */
export async function sortedFrom(tagId: string, db: SpeciMapDB = defaultDb): Promise<SpecimenView[]> {
  const rows = await db.specimens.filter((s) => s.parentTagId === tagId).toArray()
  return buildSpecimens(await db.records.where('tagId').anyOf(rows.map((s) => s.tagId)).toArray(), rows)
}

const norm = (s: string) => s.trim().toLowerCase()

const sameSpecies = (a: Pick<LotPart, 'name' | 'taxon'>, b: Pick<LotPart, 'name' | 'taxon'>) =>
  a.taxon && b.taxon ? a.taxon.id === b.taxon.id : !!norm(a.name) && norm(a.name) === norm(b.name)

export function lotBalance(lot: SpecimenView, sorted: SpecimenView[]): LotBalance {
  const listed = lot.kind === 'mixed_lot' && lot.composition.length > 0
  const remaining = listed ? lot.composition.map((p) => p.count) : [lot.individualCount]
  const unmatched: SpecimenView[] = []
  let sortedOut = 0
  for (const v of sorted) {
    const parts: LotPart[] =
      v.kind === 'mixed_lot' && v.composition.length
        ? v.composition
        : [{ name: v.species, taxon: v.taxon, count: v.individualCount }]
    let missed = false
    for (const p of parts) {
      sortedOut += p.count
      const i = listed ? lot.composition.findIndex((q) => sameSpecies(p, q)) : 0
      if (i < 0) missed = true
      else remaining[i] -= p.count
    }
    if (missed) unmatched.push(v)
  }
  return { remaining: remaining.map((n) => Math.max(0, n)), sortedOut, unmatched, overdrawn: remaining.some((n) => n < 0) }
}
