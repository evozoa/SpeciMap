import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({ supabase: {}, PHOTO_BUCKET: 'photos' }))

import { db } from '../db/schema'
import { blankEvent } from '../events/store'
import { buildPackage } from '../export/package'
import { InatShareRunner, type InatClient, type NewObservation } from '../inat/share'
import { capture } from '../test/fixtures'
import { collectingOrigin } from './origin'
import { setKind, setParentLot } from './store'
import { specimenView } from './view'

const FIELD = { lat: 33.45, lng: -88.8, capturedAt: '2026-11-01T15:00:00.000Z', eventId: 'FIELDEVT' }
// Sorted in the lab nine days later, with an unrelated event active.
const LAB = { lat: 32.6, lng: -85.48, capturedAt: '2026-11-10T15:00:00.000Z', eventId: 'OTHEREVT' }

const view = async (tagId: string) =>
  specimenView(await db.records.where('tagId').equals(tagId).toArray(), await db.specimens.get(tagId))

async function exportRow(tagId: string) {
  const result = await buildPackage(
    [await view(tagId)],
    { institutionCode: 'AUM', collectionCode: 'Fishes', basisOfRecord: 'PreservedSpecimen', license: 'CC0-1.0', recordedBy: 'A' },
    { withPhotos: false },
  )
  const [head, row] = (await result.blob.text()).replace(/^﻿/, '').split('\r\n').map((l) => l.split(','))
  return { row: Object.fromEntries(head.map((c, i) => [c, row[i]])), warnings: result.warnings }
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  await db.events.bulkAdd([
    { ...blankEvent('FIELDEVT', 'me', new Date(FIELD.capturedAt)), fieldNumber: 'MWS 26-014', locality: 'Tibbee Creek' },
    { ...blankEvent('OTHEREVT', 'me', new Date(LAB.capturedAt)), fieldNumber: 'MWS 26-020', locality: 'Elsewhere' },
  ])
})

describe('collecting origin', () => {
  it('is the specimen itself when it was not sorted from a lot', async () => {
    await db.records.add(capture('FISH', FIELD))
    expect(await collectingOrigin(await view('FISH'))).toMatchObject({ known: true, tagId: 'FISH', eventId: 'FIELDEVT' })
  })

  it('follows mixed lot > sorted lot > individual to the field collection', async () => {
    await db.records.bulkAdd([capture('LOT', FIELD), capture('SORTED', LAB), capture('FISH', LAB)])
    await setKind('LOT', 'mixed_lot')
    await setKind('SORTED', 'sorted_lot')
    await setParentLot('SORTED', 'LOT')
    await setParentLot('FISH', 'SORTED')
    const { row, warnings } = await exportRow('FISH')
    expect(row).toMatchObject({
      decimalLatitude: '33.450000',
      decimalLongitude: '-88.800000',
      year: '2026',
      month: '11',
      day: '1',
      eventID: 'https://specimap.org/event/FIELDEVT',
      fieldNumber: 'MWS 26-014',
      locality: 'Tibbee Creek',
      georeferenceRemarks: 'Collecting location of source lot SpeciMap:LOT',
    })
    expect(warnings).toEqual([])
  })

  it('does not use the event active while sorting when the lot had none', async () => {
    await db.records.bulkAdd([capture('LOT', { ...FIELD, eventId: undefined }), capture('FISH', LAB)])
    await setKind('LOT', 'mixed_lot')
    await setParentLot('FISH', 'LOT')
    expect((await exportRow('FISH')).row).toMatchObject({ day: '1', eventID: '', locality: '' })
  })

  it('exports blanks and a warning, not the lab, when the lot is missing or links loop', async () => {
    await db.records.bulkAdd([capture('FISH', LAB), capture('A', LAB), capture('B', LAB)])
    await setParentLot('FISH', 'GONE')
    // Two phones can link in opposite directions while offline.
    const row = { individualCount: 1, confirmedCaptureIds: [], kind: 'mixed_lot' as const, dirty: 0 as const }
    await db.specimens.bulkPut([{ ...row, tagId: 'A', parentTagId: 'B' }, { ...row, tagId: 'B', parentTagId: 'A' }])
    for (const [tag, why] of [['FISH', /not on this device/], ['A', /loop/]] as const) {
      const { row, warnings } = await exportRow(tag)
      expect(row).toMatchObject({ decimalLatitude: '', decimalLongitude: '', geodeticDatum: '', eventDate: '', year: '', eventID: '' })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toMatch(why)
    }
  })
})

describe('iNaturalist sharing of a sorted fish', () => {
  const inat = {
    status: 'queued' as const, uuid: 'u', geoprivacy: 'open' as const, observationId: null,
    sharedPhotoIds: [], attempts: 0, nextAttemptAt: 0, lastError: null,
  }
  function runner() {
    const created: NewObservation[] = []
    const client: InatClient = {
      findObservationByUuid: async () => null,
      matchTaxon: async () => null,
      createObservation: async (o) => created.push(o),
      addPhoto: async () => {},
      photoBlob: async () => new Blob(),
    }
    return { created, run: new InatShareRunner(db, client) }
  }

  it('uses the place and date the lot was collected', async () => {
    await db.records.bulkAdd([capture('LOT', FIELD), capture('FISH', { ...LAB, inat })])
    await setKind('LOT', 'mixed_lot')
    await setParentLot('FISH', 'LOT')
    const { created, run } = runner()
    await run.kick()
    expect(created).toMatchObject([{ latitude: FIELD.lat, longitude: FIELD.lng, observed_on_string: FIELD.capturedAt }])
  })

  it('refuses to post the lab location when the lot is missing', async () => {
    const fish = capture('FISH', { ...LAB, inat })
    await db.records.add(fish)
    await setParentLot('FISH', 'GONE')
    const { created, run } = runner()
    await run.kick()
    expect(created).toEqual([])
    expect((await db.records.get(fish.id))?.inat).toMatchObject({ status: 'error', lastError: expect.stringMatching(/Collecting place unknown/) })
  })
})
