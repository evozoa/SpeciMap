/** The start page's list of events, and an outing's team list. Pure functions. */
import type { LocalEvent, LocalOuting, LocalOutingPerson, LocalPlan, LocalRecord } from '../db/schema'
import type { Footprint } from '../plans/geo'
import type { SpecimenView } from '../specimens/view'

export interface EventEntry {
  id: string
  date: string
  title: string
  position: { lat: number; lng: number } | null
  footprint?: Footprint
  participants: string[]
  specimens: number
  shared: boolean
  mine: boolean
  ended: boolean
  /** Waiting to join, or why joining failed. */
  note: string | null
  /** People waiting for this user (the owner) to answer. */
  requests: number
  status: LocalEvent['status']
}

export function eventEntries(
  events: LocalEvent[],
  outings: LocalOuting[],
  people: LocalOutingPerson[],
  records: LocalRecord[],
  userId: string | undefined,
  plans: LocalPlan[] = [],
): EventEntry[] {
  const outingIds = new Set([...events.filter((e) => e.isOuting).map((e) => e.id), ...outings.filter((o) => o.status !== 'failed').map((o) => o.id)])
  const children = new Map<string, LocalEvent[]>()
  for (const e of events) {
    if (e.parentEventId && outingIds.has(e.parentEventId)) children.set(e.parentEventId, [...(children.get(e.parentEventId) ?? []), e])
  }
  const captures = new Map<string, LocalRecord[]>()
  for (const r of records) {
    if (r.eventId && r.status !== 'draft') captures.set(r.eventId, [...(captures.get(r.eventId) ?? []), r])
  }
  const entry = (id: string, e: LocalEvent | undefined, o: LocalOuting | undefined): EventEntry => {
    const kids = children.get(id) ?? []
    const caps = [id, ...kids.map((k) => k.id)].flatMap((x) => captures.get(x) ?? [])
    const placed = [e, ...kids].find((x) => x?.decimalLatitude != null && x.decimalLongitude != null)
    const team = people.filter((p) => p.eventId === id)
    const names = team.filter((p) => p.status === 'owner' || p.status === 'member').map((p) => (p.userId === userId ? 'You' : p.name))
    const shared = !!e?.isOuting || !!o
    const solo = e?.recordedBy.split('|').map((s) => s.trim()).filter(Boolean) ?? []
    return {
      id,
      date: e?.eventDate ?? o!.at,
      title: e?.title || e?.locality || e?.waterBody || o?.title || kids.find((k) => k.locality)?.locality || e?.fieldNumber || (shared ? 'Team event' : 'No place name yet'),
      position: placed ? { lat: placed.decimalLatitude!, lng: placed.decimalLongitude! } : caps[0] ? { lat: caps[0].lat, lng: caps[0].lng } : null,
      // Until a visit started here has been uploaded, its plan has its shape.
      footprint: e?.footprint ?? (o?.planId && !e ? plans.find((p) => p.id === o.planId)?.footprint : undefined),
      participants: names.length ? names.sort((a, b) => Number(b === 'You') - Number(a === 'You') || a.localeCompare(b)) : !shared && solo.length ? solo : !e || e.createdBy === userId ? ['You'] : ['Another collector'],
      specimens: new Set(caps.map((c) => c.tagId)).size,
      shared,
      mine: e ? e.createdBy === userId : false,
      ended: !!e?.eventEnd,
      note: o?.status === 'joining' ? 'Joining when you have signal' : o?.status === 'starting' ? 'Shared when you have signal' : o?.status === 'asking' ? 'Waiting for the owner to add you' : null,
      requests: team.filter((p) => p.status === 'requested').length,
      status: e?.status ?? 'queued',
    }
  }
  const byId = new Map(outings.map((o) => [o.id, o]))
  const list = events
    .filter((e) => !(e.parentEventId && outingIds.has(e.parentEventId)))
    .map((e) => entry(e.id, e, byId.get(e.id)))
  const have = new Set(events.map((e) => e.id))
  for (const o of outings) if (!have.has(o.id) && o.status !== 'failed') list.push(entry(o.id, undefined, o))
  return list.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
}

/** Entries under a heading per local day, in order. */
export function byDay(entries: EventEntry[]): { day: string; entries: EventEntry[] }[] {
  const out: { day: string; entries: EventEntry[] }[] = []
  for (const e of entries) {
    const day = new Date(e.date).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' })
    if (out[out.length - 1]?.day === day) out[out.length - 1].entries.push(e)
    else out.push({ day, entries: [e] })
  }
  return out
}

export interface TeamSpecies {
  name: string
  /** Specimens and lots, newest first. */
  specimens: SpecimenView[]
  individuals: number
  collectors: string[]
}

const key = (s: string) => s.trim().toLowerCase()

/** What the team has, by species: the list that prevents collecting the same thing twice. */
export function teamSpecies(specimens: SpecimenView[], nameOf: (userId: string) => string): TeamSpecies[] {
  const out = new Map<string, TeamSpecies>()
  const add = (name: string, v: SpecimenView, count: number) => {
    const k = key(name)
    const row = out.get(k) ?? { name: name.trim(), specimens: [], individuals: 0, collectors: [] }
    row.specimens.push(v)
    row.individuals += count
    const who = nameOf(v.first.collectorId)
    if (!row.collectors.includes(who)) row.collectors.push(who)
    out.set(k, row)
  }
  for (const v of specimens) {
    if (v.kind === 'edna_filter') continue
    if (v.kind === 'mixed_lot' && v.composition.length) for (const p of v.composition) add(p.name, v, p.count)
    else add(v.species, v, v.individualCount)
  }
  return [...out.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name))
}

/** Has the team already recorded this species? (Other tags only.) */
export function alreadyHave(rows: TeamSpecies[], species: string, tagId: string | null): TeamSpecies | null {
  const row = species.trim() ? rows.find((r) => key(r.name) === key(species)) : undefined
  return row && row.specimens.some((v) => v.tagId !== tagId) ? row : null
}
