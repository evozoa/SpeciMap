import { expect, it } from 'vitest'
import { testDb } from './db'

const [ANA, BEN] = ['a', 'b'].map((c) => `00000000-0000-0000-0000-00000000000${c}`)
const T = '40000000-0000-0000-0000-000000000001'

it('templates are private; field notes follow the event and survive an older app', async () => {
  const db = await testDb()
  await db.addUser(ANA, 'ana@example.org')
  await db.addUser(BEN, 'ben@example.org')
  const add = (user: string, owner: string, prompts = '[]') => db.as(user, `insert into note_templates (id, created_by, name, prompts) values ($1, $2, 'T', $3) on conflict (id) do update set name = 'T2'`, [T, owner, prompts])
  await add(ANA, ANA)
  await add(ANA, ANA)
  expect(await db.as(BEN, 'select * from note_templates')).toEqual([])
  expect(await db.as(BEN, `delete from note_templates returning id`)).toEqual([])
  await expect(add(BEN, ANA)).rejects.toThrow(/row-level security/)
  await expect(db.as(ANA, `update note_templates set prompts = '{}'`)).rejects.toThrow(/check/)

  const notes = [{ id: 's', answers: { wind: { picked: ['Calm'] } } }]
  await db.as(ANA, `insert into events (id, created_by, event_date, field_data) values ('E', $1, now(), $2)`, [ANA, JSON.stringify(notes)])
  expect(await db.as(BEN, 'select field_data from events')).toEqual([])
  await db.as(ANA, `insert into events (id, created_by, event_date, locality) values ('E', $1, now(), 'Creek') on conflict (id) do update set locality = excluded.locality`, [ANA])
  expect(await db.as(ANA, 'select locality, field_data from events')).toEqual([{ locality: 'Creek', field_data: notes }])
}, 60_000)
