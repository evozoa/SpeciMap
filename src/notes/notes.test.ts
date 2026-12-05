import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { SpeciMapDB } from '../db/schema'
import { blankEvent } from '../events/store'
import { eventRow, fromRemote } from '../events/sync'
import { cleanPrompt, convert, describeAnswer, parseNumber, sampledDepth, summarize, templateProblem, type Answer, type NoteSheet, type NoteTemplate } from './model'
import { STARTERS } from './starters'
import { addSheet, lastUnits, removeSheet, setAnswer, templatesFor } from './store'

let n = 0
const fresh = () => new SpeciMapDB(`notes-${++n}`)
const stream = STARTERS[0]
const sheet = (answers: Record<string, Answer>, t: NoteTemplate = stream): NoteSheet => ({ id: 's', template: t.id, name: t.name, prompts: t.prompts, answers })

describe('answers', () => {
  it('converts units and reads typed numbers', () => {
    expect(convert(10, 'ft', 'm')).toBeCloseTo(3.048)
    expect(convert(68, '°F', '°C')).toBeCloseTo(20)
    expect(convert(1, 'ft', '°C')).toBeNull()
    expect(['1.5', '1,5', '-2', '.5', '1,500', 'abc', ''].map(parseNumber)).toEqual([1.5, 1.5, -2, 0.5, null, null, null])
  })
  it('shows them as written', () => {
    expect(describeAnswer({ min: 5, max: 10, unit: 'ft' })).toBe('5–10 ft')
    expect(describeAnswer({ min: 5, max: 5, unit: 'ft' })).toBe('5 ft')
    expect(describeAnswer({ value: 40, unit: '%' })).toBe('40%')
    expect(describeAnswer({ picked: ['Sand', 'Gravel'] })).toBe('Sand, Gravel')
    expect(describeAnswer({ na: true })).toBe('Not assessed')
  })
  it('gives the depth sampled in metres, not the depth of the water', () => {
    expect(sampledDepth([sheet({ 'capture-depth': { min: 5, max: 10, unit: 'ft' }, 'water-depth': { min: 0, max: 40, unit: 'ft' } })])).toEqual({ min: 1.524, max: 3.048, verbatim: '5–10 ft' })
    expect(sampledDepth([sheet({ 'capture-depth': { na: true } })])).toBeNull()
    expect(sampledDepth(undefined)).toBeNull()
  })
})

describe('a team together', () => {
  it('joins ranges across units and lists choices, keeping each person\'s own', () => {
    const lines = summarize([
      { who: 'Ana', sheets: [sheet({ 'capture-depth': { min: 5, max: 10, unit: 'ft' }, substrate: { picked: ['Sand'] }, wind: { picked: ['Calm'] }, shade: { na: true } })] },
      { who: 'You', sheets: [sheet({ 'capture-depth': { min: 0, max: 0.3048, unit: 'm' }, substrate: { picked: ['Gravel', 'Sand'] }, wind: { picked: ['Calm'] } })] },
    ])
    expect(lines).toEqual([
      { key: 'capture-depth/number', label: 'Capture depth', text: '0–10 ft', by: [{ who: 'Ana', text: '5–10 ft' }, { who: 'You', text: '0–0.3048 m' }] },
      { key: 'substrate/picked', label: 'Substrate', text: 'Sand, Gravel', by: [{ who: 'Ana', text: 'Sand' }, { who: 'You', text: 'Gravel, Sand' }] },
      { key: 'wind/picked', label: 'Wind', text: 'Calm', by: [] },
    ])
  })
  it('does not combine units that differ in kind', () => {
    const t: NoteTemplate = { id: 't', name: 'T', prompts: [{ key: 'effort', label: 'Effort', type: 'number', units: ['hauls', 's'] }] }
    const [line] = summarize([{ who: 'A', sheets: [sheet({ effort: { value: 4, unit: 'hauls' } }, t)] }, { who: 'B', sheets: [sheet({ effort: { value: 600, unit: 's' } }, t)] }])
    expect(line.text).toBe('4 hauls; 600 s')
  })
})

describe('templates', () => {
  it('starters are valid, and shared prompts are the same question', () => {
    const byKey = new Map<string, string>()
    for (const t of STARTERS) {
      expect(templateProblem(t)).toBeNull()
      for (const p of t.prompts) {
        expect(cleanPrompt(p)).toEqual(p)
        expect(byKey.get(p.key) ?? JSON.stringify(p)).toBe(JSON.stringify(p))
        byKey.set(p.key, JSON.stringify(p))
      }
    }
  })
  it('explains what is missing', () => {
    expect(templateProblem({ id: 'x', name: 'A', prompts: [{ key: 'a', label: 'A', type: 'choice', options: [] }] })).toMatch(/needs some choices/)
    expect(templateProblem({ id: 'x', name: 'A', prompts: [{ key: 'a', label: 'A', type: 'range', units: ['°C'], depth: true }] })).toMatch(/must be lengths/)
    expect(templateProblem({ id: 'x', name: 'A', prompts: [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'a ', type: 'text' }] })).toMatch(/two prompts/)
  })
})

describe('notes on an event', () => {
  it('are saved with it, re-upload it, and remember units', async () => {
    const db = fresh()
    await db.events.add({ ...blankEvent('E', 'me'), status: 'synced' })
    await addSheet('E', stream, db)
    const id = (await db.events.get('E'))!.fieldData![0].id
    await setAnswer('E', id, 'capture-depth', { min: 5, max: 10, unit: 'ft' }, db)
    await setAnswer('E', id, 'wind', { picked: ['Calm'] }, db)
    await setAnswer('E', id, 'wind', null, db)
    const e = (await db.events.get('E'))!
    expect(e.status).toBe('queued')
    expect(e.fieldData![0].answers).toEqual({ 'capture-depth': { min: 5, max: 10, unit: 'ft' } })
    expect(await lastUnits(db)).toEqual({ 'capture-depth': 'ft' })
    expect(fromRemote({ ...eventRow(e), event_photos: [] }).fieldData).toEqual(e.fieldData)
    await removeSheet('E', id, db)
    expect(eventRow((await db.events.get('E'))!).field_data).toBeNull()
  })
  it('offers the plan\'s and the team\'s templates first, each once', async () => {
    const db = fresh()
    const mine: NoteTemplate = { id: 'mine', name: 'Mine', prompts: stream.prompts }
    await db.templates.add(mine)
    await db.plans.add({ id: 'P', templates: [mine] } as never)
    await db.events.bulkAdd([
      { ...blankEvent('OUT', 'ana'), isOuting: true, planId: 'P' },
      { ...blankEvent('A', 'ana'), parentEventId: 'OUT', fieldData: [sheet({}), sheet({}, { ...mine, id: 'anas', name: 'Mussels' })] },
      { ...blankEvent('M', 'me'), parentEventId: 'OUT' },
    ])
    const groups = await templatesFor((await db.events.get('M'))!, 'me', db)
    expect(groups.map((g) => [g.title, g.templates.map((t) => t.name)])).toEqual([
      ['For this planned event', ['Mine']],
      ['Used by your team', ['Stream fish', 'Mussels']],
      ['Starters', ['Lake', 'eDNA filter', 'Bird survey', 'Roadkill survey']],
    ])
  })
})
