import { expect, it } from 'vitest'
import type { LocalRecord, LocalSpecimen } from '../db/schema'
import { teamSpecies } from '../outings/list'
import { specimenView } from '../specimens/view'
import type { ExportPrefs } from '../lib/prefs'
import { filterRow, multimediaRows, occurrenceRows, type ExportItem } from './dwc'

const prefs: ExportPrefs = { recordedBy: 'Pat Lee', institutionCode: '', collectionCode: '', basisOfRecord: 'HumanObservation', license: 'CC-BY-4.0' }
const rec = { id: 'r', tagId: '7Q4MK2XRC', collectorId: 'me', lat: 33.45, lng: -88.8, gpsAccuracyM: 6, locationAdjusted: false, capturedAt: '2026-11-01T15:00:00.000Z', notes: '1 L', species: '', status: 'synced' } as LocalRecord
const view = specimenView([rec], { tagId: '7Q4MK2XRC', individualCount: 1, confirmedCaptureIds: [], kind: 'edna_filter', volumeMl: 750, dirty: 0 } as LocalSpecimen)
const item = { specimen: view, photos: [{ fileName: '7Q4MK2XRC_1.jpg', width: 1, height: 1, fullRes: false }] } as ExportItem

it('an eDNA filter is a sample, never an organism', () => {
  expect(occurrenceRows(item, prefs)).toEqual([])
  expect(multimediaRows(item, prefs)).toEqual([])
  expect(teamSpecies([view], () => 'You')).toEqual([])
  expect(filterRow(item, prefs, () => 360)).toMatchObject({
    materialSampleID: 'SpeciMap:7Q4MK2XRC', materialSampleType: 'eDNA filter', sampleSizeValue: '750', sampleSizeUnit: 'mL', eventDate: '2026-11-01T09:00:00-06:00',
    decimalLatitude: '33.450000', associatedMedia: '7Q4MK2XRC_1.jpg', materialSampleRemarks: '1 L',
  })
})
