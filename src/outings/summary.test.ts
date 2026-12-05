import { expect, it } from 'vitest'
import type { LocalRecord } from '../db/schema'
import { blankEvent } from '../events/store'
import { EVENT_COLUMNS, eventExportRow, measurementRows } from '../export/dwc'
import type { Answer, NoteSheet } from '../notes/model'
import { STARTERS } from '../notes/starters'
import { teamExtent } from './summary'

const at = (h: number) => new Date(Date.UTC(2026, 11, 5, h))
const cap = (lat: number, h: number, status = 'synced') => ({ lat, lng: -88.8, gpsAccuracyM: 5, capturedAt: at(h).toISOString(), status }) as LocalRecord
const sheet = (id: string, answers: Record<string, Answer>): NoteSheet => ({ id, template: 't', name: 'Stream fish', prompts: STARTERS[0].prompts, answers })

it('finds when and where the team worked, and what fell outside the plan', () => {
  const parent = { ...blankEvent('P', 'ana', at(1)), footprint: [{ type: 'LineString' as const, coordinates: [[-88.8, 33.4], [-88.8, 33.5]] as [number, number][] }], surveyWidthM: 4 }
  const x = teamExtent(parent, [blankEvent('A', 'ana', at(14))], [cap(33.41, 15), cap(33.42, 17), cap(33.6, 16), cap(40, 23, 'draft')])!
  expect(x).toMatchObject({ from: at(14).toISOString(), to: at(17).toISOString(), places: 3, outside: 1 })
  expect(x.acrossM / 1000).toBeCloseTo(21.1, 0)
  expect(teamExtent(null, [], [])).toBeNull()
})

it('exports a lake: the shared event spans the depths, each person keeps theirs', () => {
  const deep = { ...blankEvent('A', 'ana'), parentEventId: 'P', fieldData: [sheet('1', { 'capture-depth': { min: 5, max: 10, unit: 'ft' }, shade: { na: true }, substrate: { picked: ['Sand', 'Silt'] } })] }
  const shore = { ...blankEvent('B', 'ben'), parentEventId: 'P', fieldData: [sheet('2', { 'capture-depth': { min: 0, max: 1, unit: 'm' } })] }
  const depth = (r: Record<(typeof EVENT_COLUMNS)[number], string>) => [r.minimumDepthInMeters, r.maximumDepthInMeters, r.verbatimDepth]
  expect(depth(eventExportRow(deep))).toEqual(['1.524', '3.048', '5–10 ft'])
  expect(depth(eventExportRow({ ...blankEvent('P', 'ana'), isOuting: true }, undefined, [deep, shore]))).toEqual(['0', '3.048', '5–10 ft | 0–1 m'])
  expect(depth(eventExportRow(blankEvent('C', 'cat')))).toEqual(['', '', ''])
  expect(measurementRows(deep, 'Ana').map((r) => [r.measurementType, r.measurementValue, r.measurementUnit, r.measurementRemarks])).toEqual([
    ['Capture depth (minimum)', '5', 'ft', ''],
    ['Capture depth (maximum)', '10', 'ft', ''],
    ['Substrate', 'Sand | Silt', '', ''],
    ['Shade cover', '', '', 'Not assessed'],
  ])
})
