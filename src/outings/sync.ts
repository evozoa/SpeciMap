/**
 * Sync of outings: send joins and requests, then refresh who is on them.
 * Specimens and notes come through the ordinary pulls, which return whatever
 * the server lets this user read.
 */
import type { LocalOuting, LocalOutingPerson, SpeciMapDB } from '../db/schema'
import { updateEvent } from '../events/store'

export interface RemotePerson {
  event_id: string
  user_id: string
  name: string
  status: 'owner' | 'member' | 'requested' | 'removed'
}

export interface RemoteSettings {
  event_id: string
  code: string
  nearby: boolean
  radius_m: number
  join_until: string
}

export interface OutingTransport {
  join(id: string, code: string): Promise<'member' | 'not_found' | 'bad_code'>
  ask(id: string, sheet?: string): Promise<'member' | 'requested' | 'removed' | 'not_found'>
  /** Start a planned visit, or join it if a teammate has. */
  startVisit(o: { planId: string; visit: string; at: string; until: string }): Promise<'member' | 'removed' | 'not_found'>
  people(): Promise<RemotePerson[]>
  settings(): Promise<RemoteSettings[]>
}

export const isConfirmed = (o: Pick<LocalOuting, 'status'> | undefined) => !o || o.status === 'owner' || o.status === 'member'

/** Teammates' notes are never ours to send. */
const ownNotes = (db: SpeciMapDB, id: string, userId: string) =>
  db.events.filter((e) => e.parentEventId === id && e.createdBy === userId).toArray()

/** Now on the team: send the notes taken while waiting, this time with the link. */
async function confirm(db: SpeciMapDB, id: string, userId: string, status: 'owner' | 'member' = 'member') {
  await db.outings.update(id, { status, error: null })
  for (const e of await ownNotes(db, id, userId)) await updateEvent(e.id, {}, db)
}

async function fail(db: SpeciMapDB, id: string, userId: string, error: string) {
  await db.outings.update(id, { status: 'failed', error })
  // The notes and specimens stay the collector's own.
  for (const e of await ownNotes(db, id, userId)) await updateEvent(e.id, { parentEventId: null }, db)
}

export async function pushJoins(userId: string, t: OutingTransport, db: SpeciMapDB): Promise<void> {
  for (const o of await db.outings.where('status').anyOf('joining', 'asking', 'starting').toArray()) {
    const res =
      o.status === 'starting'
        ? await t.startVisit({ planId: o.planId!, visit: o.visit!, at: o.at, until: o.joinUntil ?? o.at })
        : o.status === 'joining'
          ? await t.join(o.id, o.code)
          : await t.ask(o.id, o.sheet)
    if (res === 'member') await confirm(db, o.id, userId)
    else if (res === 'bad_code') await fail(db, o.id, userId, 'This QR code no longer works. Scan the team\'s current one.')
    else if (res === 'removed') await fail(db, o.id, userId, 'The owner did not add you to this event.')
    else if (res === 'not_found' && o.status === 'asking') await fail(db, o.id, userId, 'This event is no longer open to join.')
    else if (res === 'not_found' && o.status === 'starting') await fail(db, o.id, userId, 'This planned event was deleted, or you are no longer on its team.')
    // 'joining' + not_found: the owner's phone hasn't uploaded it yet. Try again later.
  }
}

export async function refreshOutings(userId: string, t: OutingTransport, db: SpeciMapDB): Promise<void> {
  const waiting = await db.outings.where('status').anyOf('joining', 'asking', 'starting').primaryKeys()
  const before = new Set(await db.outings.filter((o) => o.status === 'member').primaryKeys())
  const [people, settings] = [await t.people(), await t.settings()]
  const mine = new Map(people.filter((p) => p.user_id === userId).map((p) => [p.event_id, p.status]))
  const set = new Map(settings.map((s) => [s.event_id, s]))
  await db.transaction('rw', db.outings, db.outingPeople, async () => {
    await db.outingPeople.clear()
    await db.outingPeople.bulkPut(
      people
        .filter((p) => p.status !== 'removed' && mine.get(p.event_id) !== 'removed')
        .map<LocalOutingPerson>((p) => ({ id: `${p.event_id}:${p.user_id}`, eventId: p.event_id, userId: p.user_id, name: p.name, status: p.status as LocalOutingPerson['status'] })),
    )
    for (const [id, status] of mine) {
      if (status !== 'owner' && status !== 'member') continue
      const s = set.get(id)
      const have = await db.outings.get(id)
      await db.outings.put({
        ...have,
        id,
        status,
        code: s?.code ?? have?.code ?? '',
        nearby: s?.nearby ?? have?.nearby ?? true,
        radiusM: s?.radius_m ?? have?.radiusM ?? 1000,
        joinUntil: s ? new Date(s.join_until).toISOString() : (have?.joinUntil ?? null),
        title: have?.title ?? '',
        at: have?.at ?? new Date().toISOString(),
        error: null,
      })
    }
  })
  // Let in since we last asked: send the notes again, now with their link.
  for (const id of waiting) {
    const status = mine.get(id)
    if (status === 'member' || status === 'owner') await confirm(db, id, userId, status)
  }
  for (const id of before) {
    const now = mine.get(id)
    if (now !== 'member' && now !== 'owner') await fail(db, id, userId, 'You are no longer on this event.')
  }
}
