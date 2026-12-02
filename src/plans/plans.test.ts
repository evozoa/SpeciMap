import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { SpeciMapDB, type LocalPlan } from '../db/schema'
import { eventExportRow } from '../export/dwc'
import { blankEvent } from '../events/store'
import { answeredPrompts, clearActiveOuting, eventForCapture, getActiveOuting, rememberAnswer } from '../outings/store'
import { pushJoins, refreshOutings, type OutingTransport } from '../outings/sync'
import { currentPlans, matchPlans, startVisit, visitDay, visitId } from './store'

let n = 0
const fresh = () => new SpeciMapDB(`plans-${++n}`)
const at = (s: string) => new Date(s) // local time
const road: LocalPlan = {
  id: '30000000-0000-0000-0000-000000000001', createdBy: 'ana', title: 'Hwy 50 roadkill', startsOn: '2026-12-05', endsOn: '2026-12-31', perDay: true,
  footprint: [{ type: 'LineString', coordinates: [[-89.8, 33.45], [-87.7, 33.45]] }], decimalLatitude: 33.45, decimalLongitude: -88.7,
  coordinateUncertaintyInMeters: 100_000, surveyWidthM: 4, promptM: 50, nearby: false, code: 'x', locality: '', waterBody: '', county: '',
  stateProvince: '', countryCode: '', habitat: '', samplingProtocol: '', eventRemarks: '',
}
const on = { lat: 33.45, lng: -89.7, accuracyM: 5 }
const off = (m: number, accuracyM = 5) => ({ ...on, lat: 33.45 + m / 111_320, accuracyM })
const noon = at('2026-12-05T12:00:00')
const found = (o: Partial<Parameters<typeof matchPlans>[3]> = {}, when = noon, plan = road, events = [] as Parameters<typeof matchPlans>[1], answered: string[] = []) =>
  matchPlans([plan], events, answered, { ...on, ...o }, when).map((m) => m.id)

describe('being prompted', () => {
  const id = visitId(road.id, '2026-12-05')
  it('anywhere along the road, allowing for GPS error, but not beside it', () => {
    expect(found()).toEqual([id])
    expect(found(off(50))).toEqual([id])
    expect(found(off(70))).toEqual([])
    expect(found(off(70, 25))).toEqual([id])
    expect(found(off(400, 2000))).toEqual([]) // a useless fix doesn't match everything
  })
  it('only on the planned days, once per visit, and not after it ended', () => {
    expect(found({}, at('2026-12-04T23:00:00'))).toEqual([])
    expect(found({}, at('2026-12-31T23:00:00'))).toHaveLength(1)
    expect(found({}, at('2027-01-01T08:00:00'))).toEqual([])
    expect(found({}, noon, road, [], [id])).toEqual([])
    expect(found({}, at('2026-12-06T12:00:00'), road, [], [id])).toHaveLength(1) // asked again the next day
    const visit = { ...blankEvent(id, 'ana', noon), planId: road.id }
    expect(found({}, noon, road, [{ ...visit, eventEnd: noon.toISOString() }])).toEqual([])
  })
  it('keeps one event when a survey runs past midnight', () => {
    const visit = { ...blankEvent(id, 'ana', at('2026-12-05T21:00:00')), planId: road.id }
    expect(visitDay(road, [visit], at('2026-12-06T01:00:00'))).toBe('2026-12-05')
    expect(found({}, at('2026-12-06T01:00:00'), road, [visit])).toEqual([id])
    expect(found({}, at('2027-01-01T01:00:00'), road, [{ ...visit, id: visitId(road.id, '2026-12-31'), eventDate: at('2026-12-31T21:00:00').toISOString() }])).toHaveLength(1)
  })
  it('uses one event for all the days of a bioblitz', () => {
    const blitz = { ...road, perDay: false, endsOn: '2026-12-07' }
    expect(found({}, at('2026-12-07T09:00:00'), blitz)).toEqual([id])
  })
  it('lists plans that are not over, soonest first', () => {
    const past = { ...road, id: 'p', endsOn: '2026-12-06' }
    const later = { ...road, id: 'l', startsOn: '2026-12-20' }
    expect(currentPlans([later, past, road], at('2026-12-07T09:00:00')).map((p) => p.id)).toEqual([road.id, 'l'])
  })
})

describe('starting a visit', () => {
  const me = { userId: 'me', recordedBy: '', fieldNumberPrefix: '' }
  const server = (o: Partial<OutingTransport> = {}): OutingTransport => ({
    join: async () => 'member', ask: async () => 'requested', startVisit: async () => 'member', people: async () => [], settings: async () => [], ...o,
  })
  it('offline on two phones gives the same event, and notes link once it is confirmed', async () => {
    const [a, b] = [fresh(), fresh()]
    expect(await startVisit(road, '2026-12-05', a, noon)).toBe(await startVisit(road, '2026-12-05', b, noon))
    const notes = (await eventForCapture(me, on, a, noon))!
    expect((await a.events.get(notes))?.parentEventId).toBe(visitId(road.id, '2026-12-05'))
    await a.events.update(notes, { status: 'synced' })
    const sent: unknown[] = []
    await pushJoins('me', server({ startVisit: async (o) => (sent.push(o), 'member') }), a)
    expect(sent).toEqual([{ planId: road.id, visit: '2026-12-05', at: noon.toISOString(), until: at('2026-12-06T00:00:00').toISOString() }])
    expect((await a.events.get(notes))?.status).toBe('queued')
  })
  it('links the owner\'s notes too when a teammate started it first', async () => {
    const db = fresh()
    const id = await startVisit(road, '2026-12-05', db, noon)
    const notes = (await eventForCapture({ ...me, userId: 'ana' }, on, db, noon))!
    await db.events.update(notes, { status: 'synced' })
    await refreshOutings('ana', server({ people: async () => [{ event_id: id, user_id: 'ana', name: 'Ana', status: 'owner' }] }), db)
    expect((await db.outings.get(id))).toMatchObject({ status: 'owner', planId: road.id })
    expect((await db.events.get(notes))?.status).toBe('queued')
  })
  it('keeps one\'s specimens if the plan is gone', async () => {
    const db = fresh()
    const id = await startVisit(road, '2026-12-05', db, noon)
    const notes = (await eventForCapture(me, on, db, noon))!
    await pushJoins('me', server({ startVisit: async () => 'not_found' }), db)
    expect((await db.outings.get(id))?.status).toBe('failed')
    expect((await db.events.get(notes))?.parentEventId).toBeNull()
  })
  it('counts as answered, so pausing does not ask again', async () => {
    const db = fresh()
    const id = await startVisit(road, '2026-12-05', db, noon)
    expect((await getActiveOuting(db, noon.getTime()))?.id).toBe(id)
    await clearActiveOuting(db)
    expect(await answeredPrompts(db)).toEqual([id])
    for (let i = 0; i < 120; i++) await rememberAnswer(`v${i}`, db)
    expect(await answeredPrompts(db)).toHaveLength(100)
  })
})

it('exports the shape and surveyed width with the shared event', () => {
  const row = eventExportRow({ ...blankEvent('V', 'ana', noon), title: road.title, footprint: road.footprint, surveyWidthM: 4 }, () => 360)
  expect(row).toMatchObject({ footprintWKT: 'LINESTRING (-89.8 33.45, -87.7 33.45)', footprintSRS: 'EPSG:4326', dynamicProperties: '{"eventTitle":"Hwy 50 roadkill","surveyWidthInMeters":4}' })
})
