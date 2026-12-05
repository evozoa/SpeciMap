/**
 * Shared outings: a parent event (dwc:parentEventID) for people collecting
 * together. One person owns it; everyone keeps their own field notes as a
 * child event. Local-first: an outing can be started or joined offline, and
 * the link to the team is made when the phone reconnects (./sync.ts).
 */
import { db as defaultDb, type LocalEvent, type LocalOuting, type SpeciMapDB } from '../db/schema'
import { blankEvent, getActiveEvent, nextFieldNumber, setActiveEvent, updateEvent } from '../events/store'
import { APP_ORIGIN } from '../lib/supabase'

/** How far away others are prompted to join (metres). */
export const RADII: { m: number; label: string; hint: string }[] = [
  { m: 250, label: '250 m', hint: 'one plot or pool' },
  { m: 1000, label: '1 km', hint: 'a woodlot or stream reach' },
  { m: 5000, label: '5 km', hint: 'a park' },
  { m: 25000, label: '25 km', hint: 'a bioblitz or watershed' },
  { m: 100000, label: '100 km', hint: 'a regional survey' },
]
export const DEFAULT_RADIUS_M = 1000

export interface NewOuting {
  userId: string
  title: string
  fix: { lat: number; lng: number; accuracyM: number } | null
  nearby: boolean
  radiusM: number
  joinUntil: string
}

export async function createOuting(input: NewOuting, db: SpeciMapDB = defaultDb, now = new Date()): Promise<string> {
  const id = crypto.randomUUID()
  await db.transaction('rw', db.events, db.outings, db.meta, async () => {
    await db.events.add({
      ...blankEvent(id, input.userId, now),
      tagId: null,
      isOuting: true,
      locality: input.title.trim(),
      decimalLatitude: input.fix?.lat ?? null,
      decimalLongitude: input.fix?.lng ?? null,
      coordinateUncertaintyInMeters: input.fix ? Math.round(input.fix.accuracyM) : null,
    })
    await db.outings.add({
      id,
      status: 'owner',
      code: crypto.randomUUID().replace(/-/g, ''),
      nearby: input.nearby,
      radiusM: input.radiusM,
      joinUntil: input.joinUntil,
      title: input.title.trim(),
      at: now.toISOString(),
      error: null,
    })
    await setActiveOuting(id, db)
  })
  return id
}

/** The code is after "#", so it never reaches a web server's logs. */
export const joinLink = (o: Pick<LocalOuting, 'id' | 'code'>) => `${APP_ORIGIN}/join/${o.id}#${o.code}`

/** Join with a scanned code, or ask to join one found nearby (no code). */
export async function startJoining(
  input: { id: string; code: string | null; title?: string; /** The teammate's field sheet scanned. */ sheet?: string },
  db: SpeciMapDB = defaultDb,
  now = new Date(),
) {
  await db.transaction('rw', db.events, db.outings, db.meta, async () => {
    const have = await db.outings.get(input.id)
    if (!have || have.status === 'failed' || (have.status === 'asking' && input.code)) {
      await db.outings.put({
        id: input.id,
        status: input.code ? 'joining' : 'asking',
        code: input.code ?? '',
        nearby: true,
        radiusM: DEFAULT_RADIUS_M,
        joinUntil: null,
        title: input.title ?? have?.title ?? '',
        ...(input.sheet ? { sheet: input.sheet } : {}),
        at: now.toISOString(),
        error: null,
      })
    }
    await setActiveOuting(input.id, db)
  })
}

/** What an outing is called: its plan's name, else its place. */
export const outingTitle = (e: LocalEvent | undefined | null, o?: Pick<LocalOuting, 'title'> | null) =>
  e?.title || e?.locality || o?.title || 'Shared event'

const ANSWERED = 'promptsAnswered'

/** Outings this phone has been asked about: each is asked once. */
export async function answeredPrompts(db: SpeciMapDB = defaultDb): Promise<string[]> {
  return ((await db.meta.get(ANSWERED))?.value as string[] | undefined) ?? []
}

export async function rememberAnswer(id: string, db: SpeciMapDB = defaultDb) {
  const ids = await answeredPrompts(db)
  if (!ids.includes(id)) await db.meta.put({ key: ANSWERED, value: [...ids, id].slice(-100) })
}

/**
 * New captures go to this outing. Field notes from something else stop being
 * active, so a morning's solo event never pulls the team's specimens away
 * (or shares the morning's with the team).
 */
export async function setActiveOuting(id: string, db: SpeciMapDB = defaultDb) {
  await db.meta.put({ key: 'activeOuting', value: id })
  await rememberAnswer(id, db)
  const active = (await db.meta.get('activeEvent'))?.value as { id: string } | undefined
  if (active && (await db.events.get(active.id))?.parentEventId !== id) await db.meta.delete('activeEvent')
}

export async function clearActiveOuting(db: SpeciMapDB = defaultDb) {
  await db.meta.delete('activeOuting')
  const active = (await db.meta.get('activeEvent'))?.value as { id: string } | undefined
  if (active && (await db.events.get(active.id))?.parentEventId) await db.meta.delete('activeEvent')
}

/** The outing new captures join, until it ends or its time is up. */
export async function getActiveOuting(db: SpeciMapDB = defaultDb, now = Date.now()): Promise<LocalOuting | null> {
  const id = (await db.meta.get('activeOuting'))?.value as string | undefined
  const o = id ? await db.outings.get(id) : undefined
  if (!o || o.status === 'failed') return null
  if ((await db.events.get(o.id))?.eventEnd) return null
  // Work often runs past the time others are prompted to join. Joined
  // offline, that time isn't known yet, so assume a day.
  const until = o.joinUntil ? Date.parse(o.joinUntil) + 12 * 3_600_000 : Date.parse(o.at) + 24 * 3_600_000
  return now <= until ? o : null
}

/**
 * The event a new capture belongs to: the active field notes, or, on an
 * outing without any, notes started now for this person.
 */
export async function eventForCapture(
  who: { userId: string; recordedBy: string; fieldNumberPrefix: string },
  fix: { lat: number; lng: number; accuracyM: number } | null,
  db: SpeciMapDB = defaultDb,
  now = new Date(),
): Promise<string | undefined> {
  const outing = await getActiveOuting(db, now.getTime())
  const active = await getActiveEvent(db, now.getTime())
  if (active && (!outing || active.parentEventId === outing.id)) return active.id
  if (!outing) return undefined
  return db.transaction('rw', db.events, db.meta, async () => {
    const mine = await db.events.filter((e) => e.createdBy === who.userId && !e.isOuting).toArray()
    // Back on the outing (e.g. the next day of a bioblitz, or after 16 h).
    const today = now.toDateString()
    const again = mine.find((e) => e.parentEventId === outing.id && !e.eventEnd && new Date(e.eventDate).toDateString() === today)
    const e: LocalEvent = again ?? {
      ...blankEvent(crypto.randomUUID(), who.userId, now),
      tagId: null,
      parentEventId: outing.id,
      recordedBy: who.recordedBy.trim(),
      fieldNumber: nextFieldNumber(who.fieldNumberPrefix, mine.map((m) => m.fieldNumber), now),
      decimalLatitude: fix?.lat ?? null,
      decimalLongitude: fix?.lng ?? null,
      coordinateUncertaintyInMeters: fix ? Math.round(fix.accuracyM) : null,
    }
    if (!again) await db.events.add(e)
    await setActiveEvent(e.id, db, now)
    return e.id
  })
}

/** Put one's own field notes under an outing (shares their specimens), or take them out. */
export async function setEventOuting(eventId: string, outingId: string | null, db: SpeciMapDB = defaultDb) {
  await updateEvent(eventId, { parentEventId: outingId }, db)
  if ((await getActiveEvent(db))?.id === eventId) await setActiveEvent(eventId, db)
}

/** An event with blank place and method terms filled from its outing, for export. */
export function withOuting(e: LocalEvent, parent: LocalEvent | undefined): LocalEvent {
  if (!parent) return e
  const out = { ...e }
  for (const k of ['locality', 'waterBody', 'county', 'stateProvince', 'countryCode', 'habitat', 'samplingProtocol'] as const) {
    out[k] = e[k] || parent[k]
  }
  return out
}
