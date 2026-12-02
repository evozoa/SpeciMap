import { beforeAll, describe, expect, it } from 'vitest'
import { testDb } from './db'

const ANA = '00000000-0000-0000-0000-00000000000a'
const BEN = '00000000-0000-0000-0000-00000000000b'
const MIGRATION = '20261202000001'

let db: Awaited<ReturnType<typeof testDb>>
let n = 0

async function capture(user: string, tag: string, at = '2026-11-01T15:00:00Z', lat = 33.4567, lng = -88.8123, event: string | null = null) {
  await db.as(user, 'insert into tags (id) values ($1) on conflict do nothing', [tag])
  await db.as(
    user,
    'insert into specimens (id, tag_id, collector_id, lat, lng, captured_at, event_id) values ($1, $2, $3, $4, $5, $6, $7)',
    [`10000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, tag, user, lat, lng, at, event],
  )
}
const entity = async (tag: string) =>
  (await db.pg.query<{ kind: string; parent_tag_id: string | null; individual_count: number }>(
    'select kind, parent_tag_id, individual_count from material_entities where tag_id = $1', [tag])).rows[0]
const set = (user: string, tag: string, sql: string, params: unknown[] = []) =>
  db.as(user, `update material_entities set ${sql} where tag_id = '${tag}' returning tag_id`, params)

beforeAll(async () => {
  db = await testDb(MIGRATION)
  await db.addUser(ANA, 'ana@example.org')
  await db.addUser(BEN, 'ben@example.org')
  // Data from before the migration.
  await capture(ANA, 'AAAAAAAA1')
  await capture(ANA, 'AAAAAAAA2')
  await capture(ANA, 'AAAAAAAA3')
  await set(ANA, 'AAAAAAAA2', 'individual_count = 7')
  await set(ANA, 'AAAAAAAA3', `kind = 'mixed_lot', individual_count = 15`)
  await db.migrateFrom(MIGRATION)
}, 60_000)

describe('sample ranks', () => {
  it('splits existing specimens by count and leaves mixed lots alone', async () => {
    expect((await entity('AAAAAAAA1')).kind).toBe('individual')
    expect((await entity('AAAAAAAA2')).kind).toBe('sorted_lot')
    expect((await entity('AAAAAAAA3')).kind).toBe('mixed_lot')
  })

  it('accepts edits from older app versions', async () => {
    await capture(ANA, 'BBBBBBBB1')
    expect((await entity('BBBBBBBB1')).kind).toBe('individual')
    await set(ANA, 'BBBBBBBB1', `kind = 'specimen', individual_count = 4`)
    expect((await entity('BBBBBBBB1')).kind).toBe('sorted_lot')
    await set(ANA, 'BBBBBBBB1', `kind = 'specimen', individual_count = 1`)
    expect((await entity('BBBBBBBB1')).kind).toBe('sorted_lot')
  })

  it('never keeps a loop, and does not block the rest of the edit', async () => {
    for (const t of ['CCCCCCCC1', 'CCCCCCCC2', 'CCCCCCCC3']) await capture(ANA, t)
    await set(ANA, 'CCCCCCCC2', `parent_tag_id = 'CCCCCCCC1'`)
    await set(ANA, 'CCCCCCCC3', `parent_tag_id = 'CCCCCCCC2'`)
    await set(ANA, 'CCCCCCCC1', `parent_tag_id = 'CCCCCCCC3', individual_count = 9`)
    expect(await entity('CCCCCCCC1')).toMatchObject({ parent_tag_id: null, individual_count: 9 })
  })

  it('takes a subsample of a subsample, but not a loop', async () => {
    await capture(ANA, 'DDDDDDDD1')
    await db.as(ANA, `insert into tags (id) values ('DDDDDDDD2'), ('DDDDDDDD3')`)
    const add = (tag: string, parent: string) =>
      db.as(ANA, 'insert into material_samples (tag_id, parent_tag_id, created_by, collected_at) values ($1, $2, $3, now())', [tag, parent, ANA])
    await add('DDDDDDDD2', 'DDDDDDDD1')
    await add('DDDDDDDD3', 'DDDDDDDD2')
    await expect(
      db.as(ANA, `update material_samples set parent_tag_id = 'DDDDDDDD3' where tag_id = 'DDDDDDDD2'`),
    ).rejects.toThrow(/point at each other/)
  })

  it('still hides private records and refuses edits by others', async () => {
    expect(await db.as(BEN, `select * from material_entities where tag_id = 'AAAAAAAA1'`)).toEqual([])
    expect(await db.as(BEN, `select * from specimens`)).toEqual([])
    expect(await set(BEN, 'AAAAAAAA1', `kind = 'sorted_lot'`)).toEqual([])
    await expect(db.as(BEN, `select tag_ancestry('AAAAAAAA1')`)).rejects.toThrow(/permission denied/)
  })

  it('shows a public sorted fish where its lot was collected, rounded unless both allow exact', async () => {
    await db.as(ANA, `insert into events (id, created_by, event_date, county) values ('EV1', $1, now(), 'Clay')`, [ANA])
    await capture(ANA, 'EEEEEEEE1', '2025-11-01T15:00:00Z', 33.4567, -88.8123, 'EV1')
    await capture(ANA, 'EEEEEEEE2', '2026-02-01T15:00:00Z', 32.6, -85.4)
    await set(ANA, 'EEEEEEEE2', `parent_tag_id = 'EEEEEEEE1'`)
    await db.pg.exec(`update material_entities set visibility = 'public', generalize_public = false where tag_id = 'EEEEEEEE2'`)
    const info = async () => (await db.as<{ i: Record<string, unknown> }>(BEN, `select public_tag_info('EEEEEEEE2') i`))[0].i
    expect(await info()).toMatchObject({ rank: 'individual', year: 2025, lat: 33.5, lng: -88.8, generalized: true, county: 'Clay' })
    await db.pg.exec(`update material_entities set generalize_public = false where tag_id = 'EEEEEEEE1'`)
    expect(await info()).toMatchObject({ lat: 33.4567, generalized: false })
    expect((await db.as<{ i: unknown }>(BEN, `select public_tag_info('EEEEEEEE1') i`))[0].i).toBeNull()
  })
})
