import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { SpeciMapDB, type LocalRecord } from '../db/schema'
import { fromRemoteEntity, identificationRow, setSpecimenSpecies } from './store'
import { specimenView } from './view'

const cap = (over: Partial<LocalRecord>) => ({ id: 'c1', tagId: 'T', collectorId: 'sam', lat: 33, lng: -88, capturedAt: '2026-11-01T15:00:00.000Z', species: 'Notropis sp.', status: 'synced', ...over }) as LocalRecord

it('a holder who captured none of it can identify it; the latest name is shown', async () => {
  const db = new SpeciMapDB('holder')
  const captures = [cap({}), cap({ id: 'c2', species: 'Cyprinella venusta' })]
  expect(specimenView(captures).disagreement).toHaveLength(2)
  await setSpecimenSpecies(captures, 'pat', 'Notropis texanus', null, db)
  const s = (await db.specimens.get('T'))!
  expect(s.dirty).toBe(1)
  const v = specimenView(captures, s)
  expect([v.species, v.identification?.collectorId, v.disagreement]).toEqual(['Notropis texanus', 'pat', null])
  expect(v.captures.map((c) => c.species)).toEqual(['Notropis sp.', 'Cyprinella venusta'])
  // Round trip through the server's row.
  const back = fromRemoteEntity({ tag_id: 'T', individual_count: 1, confirmed_capture_ids: [], identification: identificationRow(s.determination!) })
  expect(back.determination).toEqual(s.determination)
  // A later identification by a capture's collector is newer again.
  expect(specimenView([cap({ identifiedAt: '2999-01-01T00:00:00.000Z', species: 'Luxilus chrysocephalus' })], s).species).toBe('Luxilus chrysocephalus')
})
