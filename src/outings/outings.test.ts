import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { SpeciMapDB, type LocalRecord } from '../db/schema'
import { blankEvent, endEvent, getActiveEvent, openFieldSheet, setActiveEvent } from '../events/store'
import { EventSyncRunner, eventRow } from '../events/sync'
import { buildSpecimens } from '../specimens/view'
import { alreadyHave, byDay, eventEntries, teamSpecies } from './list'
import { createOuting, eventForCapture, getActiveOuting, startJoining, withOuting } from './store'
import { pushJoins, refreshOutings, type OutingTransport, type RemotePerson } from './sync'

let n = 0
const fresh = () => new SpeciMapDB(`outings-${++n}`)
const now = new Date('2026-12-02T15:00:00.000Z')
const later = (h: number) => new Date(now.getTime() + h * 3_600_000)
const me = { userId: 'me', recordedBy: 'M. Collector', fieldNumberPrefix: 'MWS' }
const fix = { lat: 33.45, lng: -88.8, accuracyM: 5 }
const start = (db: SpeciMapDB) =>
  createOuting({ userId: 'me', title: 'Tibbee Creek', fix, nearby: true, radiusM: 1000, joinUntil: later(12).toISOString() }, db, now)

function server(o: Partial<OutingTransport> = {}, people: RemotePerson[] = []): OutingTransport {
  return { join: async () => 'member', ask: async () => 'requested', startVisit: async () => 'member', people: async () => people, settings: async () => [], ...o }
}
const capture = (tagId: string, o: Partial<LocalRecord> = {}): LocalRecord => ({
  id: crypto.randomUUID(), tagId, collectorId: 'me', lat: 33.45, lng: -88.8, gpsAccuracyM: 5, locationAdjusted: false,
  capturedAt: now.toISOString(), notes: '', focusScore: null, status: 'synced', syncStep: 'done', attempts: 0, nextAttemptAt: 0, lastError: null, clientMeta: {}, ...o,
})

describe('captures on a shared event', () => {
  it('go to one\'s own notes, started when needed, a new set each day', async () => {
    const db = fresh()
    const id = await start(db)
    const first = await eventForCapture(me, fix, db, now)
    expect(await db.events.get(first!)).toMatchObject({ parentEventId: id, createdBy: 'me', fieldNumber: 'MWS 26-001', decimalLatitude: 33.45 })
    expect(await eventForCapture(me, fix, db, later(1))).toBe(first)
    await db.outings.update(id, { joinUntil: later(72).toISOString() })
    expect(await eventForCapture(me, fix, db, later(24))).not.toBe(first)
  })
  it('never use notes from before the shared event', async () => {
    const db = fresh()
    await openFieldSheet({ tagId: 'SOLO', ...me }, db, now)
    const id = await start(db)
    const e = await eventForCapture(me, fix, db, now)
    expect(e).not.toBe('SOLO')
    expect((await db.events.get(e!))?.parentEventId).toBe(id)
  })
  it('follow the latest choice: opening solo notes leaves the shared event', async () => {
    const db = fresh()
    await start(db)
    await db.events.add(blankEvent('SOLO', 'me', now))
    await setActiveEvent('SOLO', db, now)
    expect(await getActiveOuting(db, now.getTime())).toBeNull()
    expect(await eventForCapture(me, fix, db, now)).toBe('SOLO')
  })
  it('a teammate\'s field sheet opens without taking over', async () => {
    const db = fresh()
    const id = await start(db)
    await db.events.add({ ...blankEvent('ANA', 'ana', now), parentEventId: id })
    await openFieldSheet({ tagId: 'ANA', ...me }, db, now)
    expect(await getActiveEvent(db, now.getTime())).toBeNull()
    expect(await eventForCapture(me, fix, db, now)).not.toBe('ANA')
  })
  it('stop joining it when it ends or its time is well past', async () => {
    const db = fresh()
    const id = await start(db)
    expect((await getActiveOuting(db, later(20).getTime()))?.id).toBe(id)
    expect(await getActiveOuting(db, later(25).getTime())).toBeNull()
    await endEvent(id, db, now)
    expect(await getActiveOuting(db, now.getTime())).toBeNull()
  })
})

describe('joining', () => {
  const offline = async () => {
    const db = fresh()
    await startJoining({ id: 'OUT', code: 'secret' }, db, now)
    const notes = (await eventForCapture(me, fix, db, now))!
    await db.events.update(notes, { status: 'synced' }) // uploaded without its link
    await db.events.add({ ...blankEvent('ANA', 'ana', now), parentEventId: 'OUT', status: 'synced' })
    return { db, notes }
  }
  it('waits for the owner to upload, then re-sends only one\'s own notes', async () => {
    const { db, notes } = await offline()
    await pushJoins('me', server({ join: async () => 'not_found' }), db)
    expect((await db.outings.get('OUT'))?.status).toBe('joining')
    await pushJoins('me', server(), db)
    expect((await db.outings.get('OUT'))?.status).toBe('member')
    expect((await db.events.get(notes))?.status).toBe('queued')
    expect((await db.events.get('ANA'))?.status).toBe('synced')
  })
  it('keeps the notes as one\'s own if the code is refused', async () => {
    const { db, notes } = await offline()
    await pushJoins('me', server({ join: async () => 'bad_code' }), db)
    expect((await db.outings.get('OUT'))?.status).toBe('failed')
    expect((await db.events.get(notes))?.parentEventId).toBeNull()
    expect((await db.events.get('ANA'))?.parentEventId).toBe('OUT')
  })
  it('links the notes when let in between asking and refreshing', async () => {
    const db = fresh()
    await startJoining({ id: 'OUT', code: null }, db, now)
    const notes = (await eventForCapture(me, fix, db, now))!
    await db.events.update(notes, { status: 'synced' })
    await pushJoins('me', server(), db)
    await refreshOutings('me', server({}, [{ event_id: 'OUT', user_id: 'me', name: 'Me', status: 'member' }]), db)
    expect((await db.outings.get('OUT'))?.status).toBe('member')
    expect((await db.events.get(notes))?.status).toBe('queued')
  })
  it('a pull while waiting keeps the link; afterwards removal clears teammates\' notes', async () => {
    const { db, notes } = await offline()
    const mine = (await db.events.get(notes))!
    const remote = { ...eventRow({ ...mine, parentEventId: null }), event_photos: [] }
    const runner = new EventSyncRunner(db, { upsertEvent: async () => {}, uploadPhoto: async () => {}, upsertPhotoRow: async () => {}, fetchAll: async () => [remote] })
    await runner.pull('me')
    expect((await db.events.get(notes))?.parentEventId).toBe('OUT')
    expect(await db.events.get('ANA')).toBeUndefined()
  })
  it('asks with the field sheet that was scanned', async () => {
    const db = fresh()
    await startJoining({ id: 'OUT', code: null, sheet: 'SHEET' }, db, now)
    const asked: unknown[] = []
    await pushJoins('me', server({ ask: async (...a) => (asked.push(a), 'requested') }), db)
    expect(asked).toEqual([['OUT', 'SHEET']])
    expect((await db.outings.get('OUT'))?.status).toBe('asking')
  })
  it('notices being removed', async () => {
    const { db, notes } = await offline()
    await pushJoins('me', server(), db)
    await refreshOutings('me', server(), db)
    expect(await db.outings.get('OUT')).toMatchObject({ status: 'failed' })
    expect((await db.events.get(notes))?.parentEventId).toBeNull()
  })
})

describe('lists', () => {
  it('shows a shared event once, with its team and everyone\'s specimens', async () => {
    const out = { ...blankEvent('OUT', 'ana', now), isOuting: true, locality: 'Tibbee Creek', decimalLatitude: 33.4, decimalLongitude: -88.8 }
    const kid = (id: string, by: string) => ({ ...blankEvent(id, by, now), parentEventId: 'OUT' })
    const solo = blankEvent('SOLO', 'me', later(-48))
    const people = [
      { id: '1', eventId: 'OUT', userId: 'ana', name: 'Ana', status: 'owner' as const },
      { id: '2', eventId: 'OUT', userId: 'me', name: 'Me', status: 'member' as const },
      { id: '3', eventId: 'OUT', userId: 'cat', name: 'Cat', status: 'requested' as const },
    ]
    const list = eventEntries([solo, kid('A', 'ana'), kid('M', 'me'), out], [], people, [capture('T1', { eventId: 'A' }), capture('T2', { eventId: 'M' })], 'me')
    expect(list.map((e) => e.id)).toEqual(['OUT', 'SOLO'])
    expect(list[0]).toMatchObject({ title: 'Tibbee Creek', participants: ['You', 'Ana'], specimens: 2, shared: true, mine: false, requests: 1 })
    expect(byDay(list).map((d) => d.entries.length)).toEqual([1, 1])
  })
  it('counts the team\'s species and spots a repeat, but not the same tag', () => {
    const views = buildSpecimens([capture('T1', { species: 'Notropis texanus', collectorId: 'ana' }), capture('T2', { species: 'notropis texanus ' })], [])
    const rows = teamSpecies(views, (id) => (id === 'me' ? 'You' : 'Ana'))
    expect(rows).toHaveLength(1)
    expect(rows[0].individuals).toBe(2)
    expect([...rows[0].collectors].sort()).toEqual(['Ana', 'You'])
    expect(alreadyHave(rows, 'Notropis Texanus', 'T3')).not.toBeNull()
    expect(alreadyHave(rows, 'Lepomis', 'T3')).toBeNull()
    expect(alreadyHave(teamSpecies(views.slice(0, 1), String), 'notropis texanus', views[0].tagId)).toBeNull()
  })
  it('fills blanks in one\'s notes from the shared event', () => {
    const parent = { ...blankEvent('OUT', 'ana'), county: 'Clay', habitat: 'riffle' }
    expect(withOuting({ ...blankEvent('M', 'me'), habitat: 'pool' }, parent)).toMatchObject({ county: 'Clay', habitat: 'pool' })
  })
})
