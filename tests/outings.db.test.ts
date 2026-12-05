import { beforeAll, describe, expect, it } from 'vitest'
import { testDb } from './db'

const u = (c: string) => `00000000-0000-0000-0000-00000000000${c}`
const [ANA, BEN, CAT, EVE] = ['a', 'b', 'c', 'e'].map(u)
const CODE = 'abcdefghijklmnopqrst'
let db: Awaited<ReturnType<typeof testDb>>
let n = 0

const event = (user: string, id: string, o: { parent?: string; outing?: boolean; lat?: number; locality?: string } = {}) =>
  db.as(
    user,
    `insert into events (id, created_by, event_date, parent_event_id, is_outing, decimal_latitude, decimal_longitude, locality)
     values ($1, $2, now(), $3, $4, $5, -88.8, $6)
     on conflict (id) do update set parent_event_id = excluded.parent_event_id, is_outing = excluded.is_outing, locality = excluded.locality`,
    [id, user, o.parent ?? null, o.outing ?? false, o.lat ?? 33.45, o.locality ?? null],
  )
async function capture(user: string, tag: string, ev: string | null = null) {
  await db.as(user, 'insert into tags (id) values ($1) on conflict do nothing', [tag])
  await db.as(user, 'insert into specimens (id, tag_id, collector_id, lat, lng, captured_at, event_id) values ($1,$2,$3,33.4567,-88.8123,now(),$4)', [
    `20000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, tag, user, ev])
}
async function subsample(user: string, tag: string, parent: string) {
  await db.as(user, 'insert into tags (id) values ($1) on conflict do nothing', [tag])
  return db.as(user, `insert into material_samples (tag_id, parent_tag_id, created_by, collected_at) values ($1,$2,$3,now())
    on conflict (tag_id) do update set parent_tag_id = excluded.parent_tag_id`, [tag, parent, user])
}
const sees = async (user: string, table: string, col: string, id: string) =>
  (await db.as(user, `select 1 from ${table} where ${col} = $1`, [id])).length > 0
const call = async (user: string, sql: string, params: unknown[] = []) =>
  (await db.as<{ r: string }>(user, `select ${sql} as r`, params))[0].r
const parentOf = async (id: string) =>
  (await db.pg.query<{ parent_event_id: string | null }>('select parent_event_id from events where id = $1', [id])).rows[0].parent_event_id

beforeAll(async () => {
  db = await testDb()
  for (const [id, name] of [[ANA, 'ana'], [BEN, 'ben'], [CAT, 'cat'], [EVE, 'eve']]) await db.addUser(id, `${name}@example.org`)
  await event(ANA, 'OUT', { outing: true, locality: 'Tibbee Creek' })
  await db.as(ANA, 'insert into outing_settings (event_id, code) values ($1, $2)', ['OUT', CODE])
  await event(ANA, 'ANA-NOTES', { parent: 'OUT' })
  await capture(ANA, 'AAAAAAAA1', 'ANA-NOTES')
  await capture(ANA, 'AAAAAAAA9') // Ana's, not from the outing
}, 60_000)

describe('links prove nothing', () => {
  it('does not show a private lot through a stranger\'s public specimen', async () => {
    await capture(EVE, 'EEEEEEEE1')
    await db.as(EVE, `update material_entities set parent_tag_id = 'AAAAAAAA9' where tag_id = 'EEEEEEEE1'`)
    await db.pg.exec(`update material_entities set visibility = 'public' where tag_id = 'EEEEEEEE1'`)
    const info = await call(EVE, `public_tag_info('EEEEEEEE1')`)
    expect(info).toMatchObject({ lat: null, lng: null, year: null, county: null })
  })
  it('does not reveal an event to someone who records a capture in it', async () => {
    await event(CAT, 'CAT-SOLO')
    await capture(EVE, 'EEEEEEEE2', 'CAT-SOLO')
    expect(await sees(EVE, 'events', 'id', 'CAT-SOLO')).toBe(false)
  })
})

describe('joining', () => {
  it('needs the right code, and strangers see nothing', async () => {
    expect(await call(BEN, 'join_outing($1, $2)', ['OUT', 'wrong'])).toBe('bad_code')
    expect(await call(BEN, 'join_outing($1, $2)', ['NOPE', CODE])).toBe('not_found')
    expect(await sees(BEN, 'outing_settings', 'event_id', 'OUT')).toBe(false)
    expect(await sees(BEN, 'events', 'id', 'OUT')).toBe(false)
    expect(await sees(BEN, 'specimens', 'tag_id', 'AAAAAAAA1')).toBe(false)
    await expect(db.as(BEN, `insert into event_members values ('OUT', $1, 'member')`, [BEN])).rejects.toThrow(/permission denied/)
    await expect(db.as(BEN, `select in_outing('OUT', $1)`, [ANA])).rejects.toThrow(/permission denied/)
  })
  it('drops a link to an outing one is not on, without failing', async () => {
    await event(EVE, 'EVE-NOTES', { parent: 'OUT' })
    expect(await parentOf('EVE-NOTES')).toBeNull()
  })
  it('lets in someone who scanned the QR code', async () => {
    expect(await call(BEN, 'join_outing($1, $2)', ['OUT', CODE])).toBe('member')
    await event(BEN, 'BEN-NOTES', { parent: 'OUT' })
    await capture(BEN, 'BBBBBBBB1', 'BEN-NOTES')
    const people = await db.as<{ name: string; status: string }>(BEN, 'select name, status from my_outing_people() order by name')
    expect(people).toEqual([{ name: 'ana', status: 'owner' }, { name: 'ben', status: 'member' }])
  })
  it('shows nearby outings without position or code; asking needs the owner\'s yes', async () => {
    const near = await db.as<Record<string, unknown>>(CAT, 'select * from nearby_outings(33.455, -88.8)')
    expect(near).toHaveLength(1)
    expect(near[0]).toMatchObject({ event_id: 'OUT', title: 'Tibbee Creek', owner: 'ana', within_m: 2000, people: 2, joined: false })
    expect(await db.as(CAT, 'select * from nearby_outings(33.50, -88.8)')).toEqual([])
    expect(await call(CAT, `request_outing('OUT')`)).toBe('requested')
    expect(await sees(CAT, 'specimens', 'tag_id', 'AAAAAAAA1')).toBe(false)
    await expect(call(CAT, `answer_outing_request('OUT', $1, true)`, [CAT])).rejects.toThrow(/Only the owner/)
    await expect(call(BEN, `answer_outing_request('OUT', $1, true)`, [CAT])).rejects.toThrow(/Only the owner/)
    await call(ANA, `answer_outing_request('OUT', $1, true)`, [CAT])
    expect(await sees(CAT, 'specimens', 'tag_id', 'AAAAAAAA1')).toBe(true)
  })
  it('prompts people only within the area and time the owner chose', async () => {
    const found = async () => (await db.as<{ within_m: number }>(EVE, 'select within_m from nearby_outings(33.55, -88.8)')).map((r) => r.within_m) // 11 km away
    expect(await found()).toEqual([])
    await db.as(ANA, `update outing_settings set radius_m = 25000 where event_id = 'OUT'`) // a bioblitz
    expect(await found()).toEqual([50000])
    await db.as(ANA, `update outing_settings set join_until = now() - interval '1 minute' where event_id = 'OUT'`)
    expect(await found()).toEqual([])
    expect(await call(EVE, `request_outing('OUT')`)).toBe('not_found')
    // Days later, still open if the owner said so.
    await db.pg.exec(`update events set event_date = now() - interval '2 days' where id = 'OUT'`)
    await db.as(ANA, `update outing_settings set join_until = now() + interval '1 day' where event_id = 'OUT'`)
    expect(await found()).toEqual([50000])
    expect(await db.as(BEN, `update outing_settings set radius_m = 100 where event_id = 'OUT' returning 1`)).toEqual([])
    await db.as(ANA, `update outing_settings set radius_m = 2000 where event_id = 'OUT'`)
  })
  it('can be hidden from people nearby', async () => {
    await db.as(ANA, `update outing_settings set nearby = false where event_id = 'OUT'`)
    expect(await db.as(EVE, 'select * from nearby_outings(33.45, -88.8)')).toEqual([])
    expect(await call(EVE, `request_outing('OUT')`)).toBe('not_found')
    await expect(db.as(ANA, `update outing_settings set code = 'x' where event_id = 'OUT'`)).rejects.toThrow(/permission denied/)
  })
})

describe('on an outing', () => {
  it('everyone sees all notes and specimens, but only from the outing', async () => {
    for (const [user, tag, notes] of [[BEN, 'AAAAAAAA1', 'ANA-NOTES'], [ANA, 'BBBBBBBB1', 'BEN-NOTES'], [CAT, 'BBBBBBBB1', 'BEN-NOTES']]) {
      expect(await sees(user, 'specimens', 'tag_id', tag)).toBe(true)
      expect(await sees(user, 'material_entities', 'tag_id', tag)).toBe(true)
      expect(await sees(user, 'events', 'id', notes)).toBe(true)
    }
    expect(await sees(BEN, 'specimens', 'tag_id', 'AAAAAAAA9')).toBe(false)
    expect(await sees(EVE, 'specimens', 'tag_id', 'BBBBBBBB1')).toBe(false)
    expect(await sees(EVE, 'events', 'id', 'BEN-NOTES')).toBe(false)
  })
  it('nobody can edit another\'s notes or specimens', async () => {
    expect(await db.as(BEN, `update events set locality = 'x' where id in ('ANA-NOTES', 'OUT') returning id`)).toEqual([])
    expect(await db.as(BEN, `update material_entities set individual_count = 5 where tag_id = 'AAAAAAAA1' returning tag_id`)).toEqual([])
  })
  it('anyone can subsample a teammate\'s specimen, and it stays linked for all', async () => {
    await subsample(BEN, 'BBBBBBBB2', 'AAAAAAAA1')
    await subsample(CAT, 'CCCCCCCC2', 'AAAAAAAA1')
    await subsample(CAT, 'CCCCCCCC3', 'BBBBBBBB2') // a subsample of Ben's subsample
    for (const user of [ANA, BEN, CAT]) {
      expect(await db.as(user, `select tag_id from material_samples where parent_tag_id = 'AAAAAAAA1' order by 1`)).toHaveLength(2)
      expect(await sees(user, 'material_samples', 'tag_id', 'CCCCCCCC3')).toBe(true)
    }
    await expect(subsample(EVE, 'EEEEEEEE3', 'AAAAAAAA1')).rejects.toThrow(/row-level security/)
    await expect(subsample(BEN, 'BBBBBBBB3', 'AAAAAAAA9')).rejects.toThrow(/row-level security/)
  })
  it('fish sorted later from an outing\'s lot are shared too', async () => {
    await capture(BEN, 'BBBBBBBB4')
    expect(await sees(CAT, 'specimens', 'tag_id', 'BBBBBBBB4')).toBe(false)
    await db.as(BEN, `update material_entities set parent_tag_id = 'AAAAAAAA1' where tag_id = 'BBBBBBBB4'`)
    expect(await sees(CAT, 'specimens', 'tag_id', 'BBBBBBBB4')).toBe(true)
  })
  it('after a transfer the team still sees it, but new subsamples need the new holder', async () => {
    await db.pg.query(`update material_entities set custodian_user = $1 where tag_id = 'AAAAAAAA1'`, [EVE])
    expect(await sees(BEN, 'specimens', 'tag_id', 'AAAAAAAA1')).toBe(true)
    await expect(subsample(BEN, 'BBBBBBBB5', 'AAAAAAAA1')).rejects.toThrow(/row-level security/)
    await subsample(BEN, 'BBBBBBBB2', 'AAAAAAAA1') // re-sending an earlier one still works
  })
  it('removing someone ends access both ways and retires the QR code', async () => {
    await call(ANA, `remove_outing_member('OUT', $1)`, [BEN])
    expect(await sees(BEN, 'specimens', 'tag_id', 'AAAAAAAA1')).toBe(false)
    expect(await sees(CAT, 'events', 'id', 'BEN-NOTES')).toBe(false)
    expect(await sees(BEN, 'specimens', 'tag_id', 'BBBBBBBB1')).toBe(true)
    expect(await call(BEN, 'join_outing($1, $2)', ['OUT', CODE])).toBe('bad_code')
    await event(BEN, 'BEN-NOTES', { parent: 'OUT' })
    expect(await parentOf('BEN-NOTES')).toBeNull()
  })
  it('leaving takes one\'s own notes out, and the code lets one back in', async () => {
    await event(CAT, 'CAT-NOTES', { parent: 'OUT' })
    await call(CAT, `leave_outing('OUT')`)
    expect(await parentOf('CAT-NOTES')).toBeNull()
    expect(await sees(CAT, 'events', 'id', 'OUT')).toBe(false)
    const [{ code }] = await db.as<{ code: string }>(ANA, `select code from outing_settings where event_id = 'OUT'`)
    expect(await call(CAT, 'join_outing($1, $2)', ['OUT', code])).toBe('member')
    await call(BEN, `leave_outing('OUT')`) // leaving can't undo being removed
    expect(await db.pg.query(`select 1 from event_members where user_id = $1 and status = 'removed'`, [BEN])).toMatchObject({ rows: [{}] })
  })
  it('an app that does not know about outings cannot undo one', async () => {
    await event(ANA, 'OUT', { outing: false, locality: 'Tibbee Creek at Hwy 50' })
    expect((await db.pg.query(`select is_outing, locality from events where id = 'OUT'`)).rows[0]).toEqual({ is_outing: true, locality: 'Tibbee Creek at Hwy 50' })
  })
})

describe('joining by a teammate\'s field sheet', () => {
  const DAN = u('d')
  const info = (user: string, tag: string) => call(user, 'sheet_info($1)', [tag]) as unknown as Promise<Record<string, unknown>>
  const sheet = async (user: string, tag: string, parent: string | null) => {
    await db.as(user, 'insert into tags (id) values ($1) on conflict do nothing', [tag])
    await db.as(user, 'insert into events (id, tag_id, created_by, event_date, parent_event_id, locality) values ($1, $1, $2, now(), $3, $4)', [tag, user, parent, 'Secret spring'])
  }
  beforeAll(async () => {
    await db.addUser(DAN, 'dan@example.org')
    await event(ANA, 'OUT2', { outing: true, locality: 'Secret spring' })
    await db.as(ANA, 'insert into outing_settings (event_id, code, nearby) values ($1, $2, false)', ['OUT2', CODE])
    await call(BEN, `join_outing('OUT2', $1)`, [CODE])
    await sheet(BEN, 'SHEETBEN1', 'OUT2')
    await sheet(BEN, 'SHEETBEN2', null)
  })
  it('says whose it is, without the place or code', async () => {
    const i = await info(DAN, 'SHEETBEN1')
    expect(i).toMatchObject({ state: 'join', event_id: 'OUT2', holder: 'ben', owner: 'ana' })
    expect(Object.keys(i).sort()).toEqual(['event_id', 'holder', 'owner', 'started', 'state'])
    expect(await info(DAN, 'SHEETBEN2')).toEqual({ state: 'closed' })
    expect(await info(DAN, 'UNUSED001')).toEqual({ state: 'free' })
    const [batch] = await db.as<{ id: string }>(ANA, `insert into tag_batches (created_by, tag_count, format, page_size) values ($1, 1, 'fieldsheet', 'letter') returning id`, [ANA])
    await db.as(ANA, `insert into tags (id, batch_id, seq) values ('PRNTED001', $1, 1)`, [batch.id])
    expect(await info(DAN, 'PRNTED001')).toEqual({ state: 'free', printed_by: 'ana' })
    expect(await info(ANA, 'PRNTED001')).toEqual({ state: 'free' })
    expect(await info(DAN, 'AAAAAAAA9')).toEqual({ state: 'other' })
    expect(await info(BEN, 'SHEETBEN2')).toEqual({ state: 'readable' })
    expect(await info(ANA, 'SHEETBEN1')).toEqual({ state: 'readable' })
  })
  it('lets its finder ask, though hidden from people nearby; the owner decides', async () => {
    expect(await call(DAN, `request_outing('OUT2')`)).toBe('not_found')
    expect(await call(DAN, `request_outing('OUT2', 'SHEETBEN2')`)).toBe('not_found')
    expect(await call(DAN, `request_outing('OUT2', 'SHEETBEN1')`)).toBe('requested')
    expect(await info(DAN, 'SHEETBEN1')).toMatchObject({ state: 'requested' })
    expect(await sees(DAN, 'events', 'id', 'SHEETBEN1')).toBe(false)
    // Still waiting, not refused, once the time to join has passed.
    await db.as(ANA, `update outing_settings set join_until = now() - interval '1 minute' where event_id = 'OUT2'`)
    expect(await call(DAN, `request_outing('OUT2')`)).toBe('requested')
    expect(await call(EVE, `request_outing('OUT2', 'SHEETBEN1')`)).toBe('not_found')
    expect(await info(EVE, 'SHEETBEN1')).toEqual({ state: 'closed' })
    await call(ANA, `answer_outing_request('OUT2', $1, true)`, [DAN])
    expect(await info(DAN, 'SHEETBEN1')).toEqual({ state: 'readable' })
    expect(await sees(DAN, 'events', 'id', 'SHEETBEN1')).toBe(true)
    await call(ANA, `remove_outing_member('OUT2', $1)`, [DAN])
    expect(await call(DAN, `request_outing('OUT2', 'SHEETBEN1')`)).toBe('removed')
    expect(await info(DAN, 'SHEETBEN1')).toEqual({ state: 'closed' })
  })
})
