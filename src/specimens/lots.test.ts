import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'

vi.mock('../lib/supabase', () => ({ supabase: {}, PHOTO_BUCKET: 'photos' }))

import { db } from '../db/schema'
import { buildPackage } from '../export/package'
import { createSubsample } from '../subsamples/store'
import { capture } from '../test/fixtures'
import { setComposition, setIndividualCount, setKind, setParentLot } from './store'
import { buildSpecimens } from './view'

const prefs = { institutionCode: 'AUM', collectionCode: 'Fishes', basisOfRecord: 'PreservedSpecimen' as const, license: 'CC0-1.0' as const, recordedBy: 'A' }

async function exportAll() {
  const all = buildSpecimens(await db.records.toArray(), await db.specimens.toArray())
  const { blob, warnings } = await buildPackage(all, prefs)
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const table = (name: string) => {
    const [head, ...rows] = strFromU8(files[name]).replace(/^﻿/, '').trimEnd().split('\r\n').map((l) => [...l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1] ?? m[2]))
    return rows.map((r) => Object.fromEntries(head.map((c, i) => [c, r[i]])))
  }
  const occ = table('occurrence.csv')
  const counts = Object.fromEntries(occ.map((r) => [r.occurrenceID.split('/').pop(), Number(r.individualCount)])) as Record<string, number>
  return { table, counts, warnings, total: Object.values(counts).reduce((a, b) => a + b, 0) }
}

const sortOut = async (tag: string, lot: string, species: string, count = 1) => {
  await db.records.add(capture(tag, { species }))
  if (count > 1) await setIndividualCount(tag, count)
  await setParentLot(tag, lot)
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  await db.records.add(capture('MIXED', { species: '' }))
  await setKind('MIXED', 'mixed_lot')
  await setComposition('MIXED', [
    { name: 'Notropis texanus', taxon: null, count: 12 },
    { name: 'Lepomis', taxon: null, count: 3 },
  ])
})

describe('exporting lots', () => {
  it('counts every fish once through mixed lot > sorted lot > individual', async () => {
    await sortOut('SORTED', 'MIXED', 'notropis texanus', 10)
    await sortOut('FISH', 'SORTED', 'Notropis texanus')
    const { counts, total, warnings } = await exportAll()
    expect(counts).toEqual({ 'MIXED#1': 2, 'MIXED#2': 3, SORTED: 9, FISH: 1 })
    expect(total).toBe(15)
    expect(warnings).toEqual([])
  })

  it('drops the row of a species with none left, and links photos to one that remains', async () => {
    const lot = (await db.records.toArray())[0]
    await db.photos.add({ id: 'p', recordId: lot.id, blob: new Blob(['x']), width: 1, height: 1, bytes: 1, uploaded: 1 })
    await sortOut('SORTED', 'MIXED', 'Notropis texanus', 12)
    const { counts, table } = await exportAll()
    expect(counts).toEqual({ 'MIXED#2': 3, SORTED: 12 })
    expect(table('multimedia.csv')[0].occurrenceID).toMatch(/MIXED#2$/)
  })

  it('warns when a sorted fish is not on the list, or too many came out', async () => {
    await sortOut('ODD', 'MIXED', 'Percina')
    await sortOut('MANY', 'MIXED', 'Lepomis', 5)
    const { counts, warnings } = await exportAll()
    expect(counts).toEqual({ 'MIXED#1': 12, ODD: 1, MANY: 5 })
    expect(warnings.join('\n')).toMatch(/isn't on that lot's list[\s\S]*more individuals were sorted out/)
  })

  it('links everything to what it came from, down to a DNA extract', async () => {
    await sortOut('FISH', 'MIXED', 'Lepomis')
    const sub = { createdBy: 'me', eventId: null, preservation: '', remarks: '' }
    await createSubsample({ ...sub, tagId: 'CLIP', parentTagId: 'FISH', sampleType: 'Fin clip' })
    await createSubsample({ ...sub, tagId: 'DNA', parentTagId: 'CLIP', sampleType: 'DNA extract' })
    const { table } = await exportAll()
    expect(table('relationships.csv').map((r) => Object.values(r).join(' '))).toEqual([
      'SpeciMap:FISH sorted from SpeciMap:MIXED',
      'SpeciMap:DNA subsample of SpeciMap:CLIP',
      'SpeciMap:CLIP subsample of SpeciMap:FISH',
    ])
    expect(table('subsamples.csv').find((r) => r.materialSampleID === 'SpeciMap:DNA')).toMatchObject({
      materialEntityID: 'SpeciMap:FISH',
      occurrenceID: 'https://specimap.org/specimen/FISH',
    })
  })
})
