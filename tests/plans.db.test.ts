import { beforeAll, describe, expect, it } from 'vitest'
import { distanceM, type Footprint } from '../src/plans/geo'
import { testDb } from './db'

const u = (c: string) => `00000000-0000-0000-0000-00000000000${c}`
const [ANA, BEN, CAT, EVE] = ['a', 'b', 'c', 'e'].map(u)
const PLAN = '30000000-0000-0000-0000-000000000001'
const CODE = 'abcdefghijklmnopqrst'
const TODAY = new Date().toISOString().slice(0, 10)
const VISIT = `${PLAN}_${TODAY}`
const road: Footprint = [{ type: 'LineString', coordinates: [[-88.8, 33.45], [-88.4, 33.5]] }]
const lake: Footprint = [{ type: 'Polygon', coordinates: [[[-88.8, 33.4], [-88.7, 33.4], [-88.7, 33.5], [-88.75, 33.45], [-88.8, 33.5], [-88.8, 33.4]]] }]
let db: Awaited<ReturnType<typeof testDb>>

const call = async (user: string, sql: string, params: unknown[] = []) => (await db.as<{ r: string }>(user, `select ${sql} as r`, params))[0].r
const plan = (user: string, id: string, fp: unknown, o: { nearby?: boolean } = {}) =>
  db.as(user, `insert into event_plans (id, created_by, title, starts_on, ends_on, footprint, decimal_latitude, decimal_longitude, survey_width_m, nearby, code, county)
    values ($1, $2, 'Hwy 50 roadkill', $3, $3, $4, 33.475, -88.6, 4, $5, $6, 'Clay')`, [id, user, TODAY, JSON.stringify(fp), o.nearby ?? false, CODE])
const start = (user: string, at = new Date().toISOString()) =>
  call(user, 'start_visit($1, $2, $3, $4)', [PLAN, TODAY, at, new Date(Date.now() + 12 * 36e5).toISOString()])

beforeAll(async () => {
  db = await testDb()
  for (const [id, name] of [[ANA, 'ana'], [BEN, 'ben'], [CAT, 'cat'], [EVE, 'eve']]) await db.addUser(id, `${name}@example.org`)
  await plan(ANA, PLAN, road, { nearby: true })
}, 60_000)

describe('footprints', () => {
  it('refuses shapes that are not lines or closed areas', async () => {
    const bad = [[], {}, [{ type: 'Point', coordinates: [1, 2] }], [{ type: 'LineString', coordinates: [[1, 2]] }],
      [{ type: 'LineString', coordinates: [[1, 2], [200, 2]] }], [{ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }], [{ type: 'LineString', coordinates: ['x', 'y'] }]]
    for (const fp of bad) expect(await call(ANA, 'valid_footprint($1)', [JSON.stringify(fp)])).toBe(false)
    for (const fp of [road, lake, [...road, ...lake]]) expect(await call(ANA, 'valid_footprint($1)', [JSON.stringify(fp)])).toBe(true)
  })
  it('measures the same distances as the phone', async () => {
    for (const fp of [road, lake, [...road, ...lake]]) {
      for (const [lat, lng] of [[33.45, -88.8], [33.4751, -88.6], [33.42, -88.75], [33.48, -88.75], [33.6, -88.2], [33.4, -89]]) {
        const server = Number(await call(ANA, 'footprint_distance_m($1, $2, $3)', [JSON.stringify(fp), lat, lng]))
        expect(server).toBeCloseTo(distanceM(fp, { lat, lng }), 3)
      }
    }
  })
})

describe('plans', () => {
  it('are private to the owner until someone has the link', async () => {
    expect(await db.as(BEN, 'select id from event_plans')).toEqual([])
    expect(await db.as(BEN, 'select * from plan_people($1)', [PLAN])).toEqual([])
    expect(await start(BEN)).toBe('not_found')
    expect(await call(BEN, 'join_plan($1, $2)', [PLAN, 'wrong'])).toBe('bad_code')
    for (const who of [BEN, CAT]) expect(await call(who, 'join_plan($1, $2)', [PLAN, CODE])).toBe('member')
    expect(await db.as(BEN, 'select id from event_plans')).toHaveLength(1)
    expect(await db.as<{ name: string }>(BEN, 'select name from plan_people($1) order by name', [PLAN])).toEqual([{ name: 'ana' }, { name: 'ben' }, { name: 'cat' }])
  })
  it('can be changed only by the owner', async () => {
    expect(await db.as(BEN, `update event_plans set title = 'x' returning id`)).toEqual([])
    await expect(db.as(ANA, `update event_plans set code = 'x'`)).rejects.toThrow(/permission denied/)
    await expect(db.as(EVE, 'insert into plan_members (plan_id, user_id) values ($1, $2)', [PLAN, EVE])).rejects.toThrow(/permission denied/)
    await expect(call(BEN, 'remove_plan_member($1, $2)', [PLAN, CAT])).rejects.toThrow(/Only the owner/)
  })
})

describe('visits', () => {
  it('anyone invited can start one; the plan owner owns it, and a second start joins it', async () => {
    expect(await start(BEN)).toBe('member')
    expect(await start(BEN)).toBe('member')
    expect(await start(CAT)).toBe('member')
    expect(await start(ANA)).toBe('member')
    const visits = await db.as<Record<string, unknown>>(CAT, `select id, created_by, is_outing, title, county, survey_width_m, footprint from events where plan_id = $1`, [PLAN])
    expect(visits).toEqual([{ id: VISIT, created_by: ANA, is_outing: true, title: 'Hwy 50 roadkill', county: 'Clay', survey_width_m: 4, footprint: road }])
    const people = await db.as<{ name: string; status: string }>(ANA, 'select name, status from my_outing_people() order by name')
    expect(people).toEqual([{ name: 'ana', status: 'owner' }, { name: 'ben', status: 'member' }, { name: 'cat', status: 'member' }])
  })
  it('keep an app that does not know about plans from wiping the shape', async () => {
    await db.as(ANA, `update events set locality = 'Hwy 50' where id = $1`, [VISIT])
    expect((await db.as<{ footprint: unknown }>(ANA, 'select footprint from events where id = $1', [VISIT]))[0].footprint).toEqual(road)
  })
  it('are suggested along the whole line, not around its middle', async () => {
    const near = async (lat: number, lng: number) => (await db.as<{ event_id: string }>(EVE, 'select event_id from nearby_outings($1, $2)', [lat, lng])).map((r) => r.event_id)
    expect(await near(33.4502, -88.7999)).toEqual([VISIT]) // the west end, 18 km from the middle
    expect(await near(33.48, -88.6)).toEqual([]) // 500 m off the road, near the middle
  })
  it('do not fall for an event squatting on the id', async () => {
    const id = '30000000-0000-0000-0000-000000000002'
    await plan(ANA, id, lake)
    await call(BEN, 'join_plan($1, $2)', [id, CODE])
    await db.as(BEN, 'insert into events (id, created_by, event_date, is_outing, plan_id) values ($1, $2, now(), true, $3)', [`${id}_${TODAY}`, BEN, id])
    expect(await call(ANA, 'start_visit($1, $2, now(), now())', [id, TODAY])).toBe('not_found')
  })
  it('someone removed from a visit, or from the plan, cannot start their way back in', async () => {
    await call(ANA, 'remove_outing_member($1, $2)', [VISIT, BEN])
    expect(await start(BEN)).toBe('removed')
    await call(ANA, 'remove_plan_member($1, $2)', [PLAN, BEN])
    expect(await db.as(BEN, 'select id from event_plans where id = $1', [PLAN])).toEqual([])
    expect(await call(BEN, 'join_plan($1, $2)', [PLAN, CODE])).toBe('bad_code')
  })
  it('outlive their plan', async () => {
    await db.as(ANA, 'delete from event_plans where id = $1', [PLAN])
    expect(await db.as(CAT, 'select title, plan_id, footprint from events where id = $1', [VISIT])).toEqual([{ title: 'Hwy 50 roadkill', plan_id: null, footprint: road }])
  })
})
