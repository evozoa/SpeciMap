import { beforeAll, describe, expect, it } from 'vitest'
import { testDb } from './db'

const [PAT, SAM, EVE] = ['1', '2', '3'].map((c) => `00000000-0000-0000-0000-00000000000${c}`) // printer, scanner, stranger
let db: Awaited<ReturnType<typeof testDb>>
const id = (n: number) => `30000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const capture = (user: string, tag: string, n: number, event: string | null = null) =>
  db.as(user, `insert into specimens (id, tag_id, collector_id, lat, lng, captured_at, species, event_id) values ($1,$2,$3,33.4567,-88.8123,now(),'Notropis sp.',$4)`, [id(n), tag, user, event])
const sees = async (user: string, table: string, tag: string) => (await db.as(user, `select 1 from ${table} where tag_id = $1`, [tag])).length > 0
const setCount = (user: string, tag: string, n: number) => db.as(user, `update material_entities set individual_count = $2 where tag_id = $1 returning 1`, [tag, n])
const species = async (n: number) => (await db.pg.query<{ species: string }>('select species from specimens where id = $1', [id(n)])).rows[0]?.species
const upsert = (user: string, tag: string, n: number, name: string) =>
  db.as(user, `insert into specimens (id, tag_id, collector_id, lat, lng, captured_at, species) values ($1,$2,$3,33.4567,-88.8123,now(),$4)
    on conflict (id) do update set species = excluded.species, tag_id = excluded.tag_id, collector_id = excluded.collector_id`, [id(n), tag, user, name])
async function transfer(from: string, toEmail: string, to: string, tag: string) {
  const [{ t }] = await db.as<{ t: string }>(from, `select start_transfer($1, null, $2, 'gift', null, null, null, null, 'Lab') as t`, [tag, toEmail])
  await db.as(to, `select respond_transfer($1, true)`, [t])
}

beforeAll(async () => {
  db = await testDb()
  for (const [u, e] of [[PAT, 'pat'], [SAM, 'sam'], [EVE, 'eve']]) await db.addUser(u, `${e}@example.org`)
  const [b] = await db.as<{ id: string }>(PAT, `insert into tag_batches (created_by, tag_count, format, page_size) values ($1, 2, 'insert', 'letter') returning id`, [PAT])
  await db.as(PAT, `insert into tags (id, batch_id, seq) values ('PRNTTAG01', $1, 1), ('PRNTTAG02', $1, 2)`, [b.id])
  await db.as(SAM, `insert into events (id, created_by, event_date, locality) values ('SAMEVENT', $1, now(), 'Tibbee Creek')`, [SAM])
  await capture(SAM, 'PRNTTAG01', 1, 'SAMEVENT')
  await db.as(SAM, `insert into material_samples (tag_id, parent_tag_id, created_by, collected_at) values ('PRNTTAG02', 'PRNTTAG01', $1, now())`, [SAM])
}, 60_000)

describe('tags printed by someone else', () => {
  it('lets the printer see what is recorded, with its place, and no one else', async () => {
    for (const [table, tag] of [['specimens', 'PRNTTAG01'], ['material_entities', 'PRNTTAG01'], ['material_samples', 'PRNTTAG02']]) {
      expect(await sees(PAT, table, tag)).toBe(true)
      expect(await sees(EVE, table, tag)).toBe(false)
    }
    expect(await db.as(PAT, `select locality from events where id = 'SAMEVENT'`)).toEqual([{ locality: 'Tibbee Creek' }])
  })
  it('lets only the scanner write until custody is transferred', async () => {
    expect(await setCount(PAT, 'PRNTTAG01', 5)).toEqual([])
    await expect(capture(PAT, 'PRNTTAG01', 2)).rejects.toThrow(/row-level security/)
    await expect(db.as(PAT, `select set_privacy('PRNTTAG01', 'public', false)`)).rejects.toThrow(/Only the custodian/)
    await expect(db.as(PAT, `select start_transfer('PRNTTAG01', null, 'pat@example.org', 'gift', null, null, null, null, 'x')`)).rejects.toThrow(/Only the custodian/)
    expect(await setCount(SAM, 'PRNTTAG01', 2)).toHaveLength(1)
  })
  it('after the transfer the printer writes and the scanner only reads', async () => {
    await transfer(SAM, 'pat@example.org', PAT, 'PRNTTAG01')
    expect(await setCount(PAT, 'PRNTTAG01', 3)).toHaveLength(1)
    expect(await setCount(SAM, 'PRNTTAG01', 9)).toEqual([])
    expect(await sees(SAM, 'specimens', 'PRNTTAG01')).toBe(true)
    // An older app's edit is ignored without an error; a deletion does nothing.
    await upsert(SAM, 'PRNTTAG01', 1, 'Changed later')
    expect(await species(1)).toBe('Notropis sp.')
    expect(await db.as(SAM, `delete from specimens where id = $1 returning 1`, [id(1)])).toEqual([])
    // The subsample is transferred separately.
    expect(await db.as(SAM, `update material_samples set remarks = 'mine' where tag_id = 'PRNTTAG02' returning 1`)).toHaveLength(1)
    expect(await db.as(PAT, `update material_samples set remarks = 'x' where tag_id = 'PRNTTAG02' returning 1`)).toEqual([])
  })
  it('the new holder can identify it, signed as themselves', async () => {
    const set = (user: string, name: string) =>
      db.as(user, `update material_entities set identification = $1 where tag_id = 'PRNTTAG01' returning identification`, [
        JSON.stringify({ species: name, identified_by: EVE, identified_at: '2999-01-01T00:00:00Z' })])
    expect(await set(SAM, 'No')).toEqual([])
    const [row] = (await set(PAT, 'Notropis texanus')) as { identification: { identified_by: string; identified_at: string } }[]
    expect(row.identification.identified_by).toBe(PAT)
    expect(Date.parse(row.identification.identified_at)).toBeLessThanOrEqual(Date.now() + 1000)
    await db.as(PAT, `select set_privacy('PRNTTAG01', 'public', true)`)
    const [{ i }] = await db.as<{ i: { species: string } }>(EVE, `select public_tag_info('PRNTTAG01') as i`)
    expect(i.species).toBe('Notropis texanus')
    await db.as(PAT, `select set_privacy('PRNTTAG01', 'private', true)`)
  })
  it('the printer still sees it after it passes to someone else', async () => {
    await transfer(PAT, 'eve@example.org', EVE, 'PRNTTAG01')
    expect(await sees(PAT, 'specimens', 'PRNTTAG01')).toBe(true)
    expect(await setCount(PAT, 'PRNTTAG01', 4)).toEqual([])
  })
})

it('a capture can not be moved onto someone else\'s tag to read it', async () => {
  for (const [u, t, n] of [[SAM, 'SAMTAG001', 10], [EVE, 'EVETAG001', 11]] as const) {
    await db.as(u, 'insert into tags (id) values ($1)', [t])
    await capture(u, t, n)
  }
  await expect(db.as(EVE, `update specimens set tag_id = 'SAMTAG001' where id = $1`, [id(11)])).rejects.toThrow(/already used/)
  expect(await sees(EVE, 'specimens', 'SAMTAG001')).toBe(false)
  // To an unused tag, as when correcting a reused one, is fine.
  await db.as(EVE, `insert into tags (id) values ('EVETAG002')`)
  expect(await db.as(EVE, `update specimens set tag_id = 'EVETAG002' where id = $1 returning 1`, [id(11)])).toHaveLength(1)
  // Nor can one become a tag's printer once it exists.
  const [b] = await db.as<{ id: string }>(EVE, `insert into tag_batches (created_by, tag_count, format, page_size) values ($1, 1, 'insert', 'letter') returning id`, [EVE])
  await db.as(EVE, `insert into tags (id, batch_id) values ('SAMTAG001', $1) on conflict do nothing`, [b.id])
  expect(await db.as(EVE, `update tags set batch_id = $1 where id = 'SAMTAG001' returning 1`, [b.id])).toEqual([])
  expect(await sees(EVE, 'specimens', 'SAMTAG001')).toBe(false)
})

it('stores eDNA filter stickers and filters', async () => {
  await db.as(PAT, `insert into tag_batches (created_by, tag_count, format, page_size) values ($1, 30, 'edna', 'letter')`, [PAT])
  await db.as(SAM, `insert into tags (id) values ('FXTER0001')`)
  await capture(SAM, 'FXTER0001', 20)
  expect(await db.as(SAM, `update material_entities set kind = 'edna_filter' where tag_id = 'FXTER0001' returning kind`)).toEqual([{ kind: 'edna_filter' }])
  const set = (who: string, ml: number | null) =>
    db.as(who, `update material_entities set volume_filtered_ml = $1 where tag_id = 'FXTER0001' returning volume_filtered_ml as ml`, [ml])
  expect(await set(SAM, 750.5)).toEqual([{ ml: 750.5 }])
  expect(await set(PAT, 1)).toEqual([]) // doesn't hold it
  await expect(set(SAM, -1)).rejects.toThrow()
  expect(await set(SAM, null)).toEqual([{ ml: null }])
})
