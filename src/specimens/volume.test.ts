import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { SpeciMapDB } from '../db/schema'
import { fromRemoteEntity, setVolume } from './store'
import { fromMl, toMl } from './volume'

it('reads mL and L, tells blank from impossible, and shows it back the same', () => {
  expect(toMl({ text: '750', unit: 'mL' })).toBe(750)
  expect(toMl({ text: '1.1', unit: 'L' })).toBe(1100)
  expect(toMl({ text: '0', unit: 'mL' })).toBe(0) // a blank
  expect(toMl({ text: ' ', unit: 'L' })).toBeNull()
  expect(toMl({ text: '-5', unit: 'mL' })).toBeUndefined()
  expect(toMl({ text: '1001', unit: 'L' })).toBeUndefined()
  for (const ml of [null, 0, 0.5, 999, 1000, 1234.567]) expect(toMl(fromMl(ml))).toBe(ml)
})

it('is an edit of the filter, waiting to upload; the rest is untouched', async () => {
  const db = new SpeciMapDB('volume')
  await db.specimens.put({ ...fromRemoteEntity({ tag_id: 'F', individual_count: 1, confirmed_capture_ids: [], kind: 'edna_filter', volume_filtered_ml: 500 }) })
  expect((await db.specimens.get('F'))!.volumeMl).toBe(500)
  await setVolume('F', null, db)
  expect(await db.specimens.get('F')).toMatchObject({ kind: 'edna_filter', volumeMl: null, dirty: 1 })
})
