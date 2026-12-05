/**
 * Darwin Core mapping for museum submissions (photo vouchers or physical
 * specimens). Pure functions, so the column mapping is unit-tested.
 *
 * Output is two tables:
 *   - occurrence: one row per specimen (all captures of one vial tag), with
 *     its collecting event's terms (eventID, fieldNumber, locality…);
 *   - multimedia: one row per photo (GBIF Simple Multimedia terms), linked
 *     by occurrenceID, naming the image file in the package.
 *
 * The vial tag identifies the physical specimen (materialEntityID, repeated
 * in otherCatalogNumbers). fieldNumber is the collector's number for the
 * event; catalogNumber is left for the museum.
 */
import { sampledDepth } from '../notes/model'
import { toWkt } from '../plans/geo'
import type { LocalEvent, LocalScan, LocalSubsample } from '../db/schema'
import type { ExportPrefs, PhotoLicense } from '../lib/prefs'
import { formatTagId } from '../lib/tagid'
import type { CollectingOrigin } from '../specimens/origin'
import type { LotBalance } from '../specimens/lots'
import { KIND_NAMES, type SpecimenView } from '../specimens/view'

export const SITE = 'https://specimap.org'

export interface Classification {
  kingdom?: string
  phylum?: string
  class?: string
  order?: string
  family?: string
  genus?: string
}

export interface ExportPhoto {
  fileName: string
  width: number
  height: number
  fullRes: boolean
  /** A teammate who took it (blank: the exporter). */
  creator?: string
}

export interface ExportItem {
  specimen: SpecimenView
  /** Where it was collected; its own first capture when absent. */
  origin?: CollectingOrigin
  /** For a lot: what is left after specimens were sorted out of it. */
  balance?: LotBalance
  photos: ExportPhoto[]
  classification?: Classification
  event?: LocalEvent
  /** Names of a teammate who collected or identified it (blank: the exporter). */
  collector?: string
  identifier?: string
  /** File names of the event's field-sheet photos in the package. */
  fieldNotes?: string[]
  /** For a mixed lot: the higher classification of each species in it. */
  partClassifications?: (Classification | undefined)[]
}

export const OCCURRENCE_COLUMNS = [
  'occurrenceID',
  'basisOfRecord',
  'institutionCode',
  'collectionCode',
  'catalogNumber',
  'materialEntityID',
  'materialEntityRemarks',
  'otherCatalogNumbers',
  'individualCount',
  'eventID',
  'parentEventID',
  'fieldNumber',
  'recordedBy',
  'eventDate',
  'year',
  'month',
  'day',
  'samplingProtocol',
  'samplingEffort',
  'habitat',
  'eventRemarks',
  'fieldNotes',
  'countryCode',
  'stateProvince',
  'county',
  'waterBody',
  'locality',
  'decimalLatitude',
  'decimalLongitude',
  'geodeticDatum',
  'coordinateUncertaintyInMeters',
  'minimumDepthInMeters',
  'maximumDepthInMeters',
  'verbatimDepth',
  'georeferenceProtocol',
  'georeferenceRemarks',
  'scientificName',
  'verbatimIdentification',
  'taxonRank',
  'taxonID',
  'taxonRemarks',
  'kingdom',
  'phylum',
  'class',
  'order',
  'family',
  'genus',
  'identifiedBy',
  'dateIdentified',
  'preparations',
  'associatedMedia',
  'associatedReferences',
  'occurrenceRemarks',
] as const

export const MULTIMEDIA_COLUMNS = [
  'occurrenceID',
  'type',
  'format',
  'identifier',
  'title',
  'description',
  'created',
  'creator',
  'license',
  'rightsHolder',
] as const

/** One row per subsample, linked to its specimen (dwc:MaterialSample). */
export const SUBSAMPLE_COLUMNS = [
  'materialSampleID',
  'relationshipOfResource',
  'materialEntityID',
  'occurrenceID',
  'materialSampleType',
  'preparations',
  'eventID',
  'eventDate',
  'recordedBy',
  'materialSampleRemarks',
] as const

/** Links between tagged items (dwc:ResourceRelationship): subject, then object. */
const depthTerms = (d: ReturnType<typeof sampledDepth>) => ({
  minimumDepthInMeters: d ? String(d.min) : '',
  maximumDepthInMeters: d ? String(d.max) : '',
  verbatimDepth: d?.verbatim ?? '',
})

/** dwc:MeasurementOrFact, one row per answer (two for a range). */
export const MEASUREMENT_COLUMNS = [
  'measurementID', 'eventID', 'measurementType', 'measurementValue', 'measurementUnit', 'measurementMethod',
  'measurementDeterminedBy', 'measurementRemarks',
] as const

export function measurementRows(e: LocalEvent, determinedBy: string): Row<typeof MEASUREMENT_COLUMNS>[] {
  return (e.fieldData ?? []).flatMap((s) =>
    s.prompts.flatMap((p) => {
      const a = s.answers[p.key]
      if (!a) return []
      const row = (value: string, unit = '', part = '', remarks = '') => ({
        measurementID: `${eventId(e.id)}#${s.id}/${p.key}${part && `/${part}`}`,
        eventID: eventId(e.id),
        measurementType: part ? `${p.label} (${part})` : p.label,
        measurementValue: value,
        measurementUnit: unit,
        measurementMethod: `Field note template: ${s.name}`,
        measurementDeterminedBy: determinedBy,
        measurementRemarks: remarks,
      })
      if ('na' in a) return [row('', '', '', 'Not assessed')]
      if ('text' in a) return [row(a.text)]
      if ('picked' in a) return [row(a.picked.join(' | '))]
      if ('value' in a) return [row(String(a.value), a.unit)]
      return [row(String(a.min), a.unit, 'minimum'), row(String(a.max), a.unit, 'maximum')]
    }),
  )
}

export const EVENT_COLUMNS = [
  'eventID', 'parentEventID', 'fieldNumber', 'recordedBy', 'eventDate', 'samplingProtocol', 'samplingEffort', 'habitat',
  'countryCode', 'stateProvince', 'county', 'waterBody', 'locality', 'decimalLatitude', 'decimalLongitude', 'geodeticDatum',
  'coordinateUncertaintyInMeters', 'minimumDepthInMeters', 'maximumDepthInMeters', 'verbatimDepth', 'footprintWKT', 'footprintSRS', 'eventRemarks', 'dynamicProperties',
] as const

/** One row per event, shared (parent) events included; their surveyed shape is here. */
export function eventExportRow(
  e: LocalEvent,
  tz: (iso: string) => number = offsetAt,
  /** For a shared event: its participants' events. */
  children: LocalEvent[] = [],
): Row<typeof EVENT_COLUMNS> {
  const depth = sampledDepth([e, ...children].flatMap((x) => x.fieldData ?? []))
  const start = localIso(e.eventDate, tz(e.eventDate)).iso
  const placed = e.decimalLatitude != null && e.decimalLongitude != null
  const extra = { ...(e.title ? { eventTitle: e.title } : {}), ...(e.surveyWidthM ? { surveyWidthInMeters: e.surveyWidthM } : {}) }
  return {
    eventID: eventId(e.id),
    parentEventID: e.parentEventId ? eventId(e.parentEventId) : '',
    fieldNumber: e.fieldNumber,
    recordedBy: e.recordedBy,
    eventDate: e.eventEnd ? `${start}/${localIso(e.eventEnd, tz(e.eventEnd)).iso}` : start,
    samplingProtocol: e.samplingProtocol,
    samplingEffort: e.samplingEffort,
    habitat: e.habitat,
    countryCode: e.countryCode,
    stateProvince: e.stateProvince,
    county: e.county,
    waterBody: e.waterBody,
    locality: e.locality,
    decimalLatitude: placed ? e.decimalLatitude!.toFixed(6) : '',
    decimalLongitude: placed ? e.decimalLongitude!.toFixed(6) : '',
    geodeticDatum: placed ? 'EPSG:4326' : '',
    coordinateUncertaintyInMeters: placed && e.coordinateUncertaintyInMeters != null ? String(Math.max(1, Math.round(e.coordinateUncertaintyInMeters))) : '',
    ...depthTerms(depth),
    footprintWKT: e.footprint ? toWkt(e.footprint) : '',
    footprintSRS: e.footprint ? 'EPSG:4326' : '',
    eventRemarks: e.eventRemarks,
    dynamicProperties: Object.keys(extra).length ? JSON.stringify(extra) : '',
  }
}

export const RELATIONSHIP_COLUMNS = ['resourceID', 'relationshipOfResource', 'relatedResourceID'] as const

/** One row per location check (a rescan after collection). */
export const LOCATION_CHECK_COLUMNS = [
  'materialEntityID',
  'checkedAt',
  'decimalLatitude',
  'decimalLongitude',
  'coordinateUncertaintyInMeters',
  'verbatimLocality',
] as const

type Row<C extends readonly string[]> = Record<C[number], string>

export const LICENSE_URL: Record<PhotoLicense, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC-BY-NC-4.0': 'https://creativecommons.org/licenses/by-nc/4.0/',
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0')

/**
 * ISO 8601 date-time with the UTC offset of `tzOffsetMin` (minutes, as from
 * Date#getTimezoneOffset). Field dates read naturally in local time; a bare
 * UTC time can put an evening collection on the next day.
 */
export function localIso(iso: string, tzOffsetMin: number): { iso: string; y: number; m: number; d: number } {
  const t = new Date(Date.parse(iso) - tzOffsetMin * 60_000)
  const y = t.getUTCFullYear()
  const m = t.getUTCMonth() + 1
  const d = t.getUTCDate()
  const sign = tzOffsetMin > 0 ? '-' : '+'
  const off = `${sign}${pad(Math.floor(Math.abs(tzOffsetMin) / 60))}:${pad(Math.abs(tzOffsetMin) % 60)}`
  const time = `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`
  return { iso: `${y}-${pad(m)}-${pad(d)}T${time}${off}`, y, m, d }
}

/** The device's UTC offset on a date (handles daylight time). */
export const offsetAt = (iso: string) => new Date(iso).getTimezoneOffset()

export const occurrenceId = (tagId: string) => `${SITE}/specimen/${tagId}`
export const eventId = (id: string) => `${SITE}/event/${id}`

export function photoFileName(tagId: string, index: number): string {
  return `${tagId}_${index + 1}.jpg`
}

export function fieldNotesFileName(eventIdValue: string, index: number): string {
  return `fieldnotes/${eventIdValue}_${index + 1}.jpg`
}

/** The capture with the collecting place and time; null when unknown. */
function collectedIn({ specimen, origin }: ExportItem) {
  if (!origin) return specimen.first
  return origin.known ? origin.first : null
}

/** dwc:eventDate: the event's interval, or the capture time without one. */
function eventDateOf(item: ExportItem, tz: (iso: string) => number) {
  const e = item.event
  const start = e?.eventDate ?? collectedIn(item)?.capturedAt
  if (!start) return null
  const s = localIso(start, tz(start))
  if (e?.eventEnd) return { ...s, iso: `${s.iso}/${localIso(e.eventEnd, tz(e.eventEnd)).iso}` }
  return s
}

/** Its rank, the lot it came from, and what has been sorted out of it. */
function entityRemarks({ specimen: v, balance }: ExportItem): string {
  const parts = [KIND_NAMES[v.kind]]
  if (v.parentTagId) parts.push(`sorted from lot SpeciMap:${v.parentTagId}`)
  if (balance?.sortedOut) {
    parts.push(`${v.individualCount} individuals as collected, ${balance.sortedOut} since sorted out under their own tags`)
  }
  return parts.join('; ')
}

export function occurrenceRow(
  item: ExportItem,
  prefs: ExportPrefs,
  tz: (iso: string) => number = offsetAt,
): Row<typeof OCCURRENCE_COLUMNS> {
  const { specimen: v, photos, classification: c = {}, event: e } = item
  const when = eventDateOf(item, tz)
  const species = v.species
  const taxon = v.taxon
  const first = collectedIn(item)
  const georef: string[] = []
  if (first?.locationAdjusted) georef.push('Position adjusted by hand on a map')
  if (first && first.tagId !== v.tagId) georef.push(`Collecting location of source lot SpeciMap:${first.tagId}`)
  if (!first) georef.push('Collecting location unknown: source lot record not available')
  const remarks: string[] = []
  if (taxon && taxon.name.toLowerCase() !== species.toLowerCase()) {
    remarks.push(`Matched to iNaturalist taxon ${taxon.name}`)
  }
  if (species && !taxon) remarks.push('Name not matched to iNaturalist')
  if (v.disagreement) remarks.push(`Identifications disagree: ${v.disagreement.join(' | ')}`)
  const shared = v.captures.find((r) => r.inat?.observationId)?.inat?.observationId
  const identifiedAt = v.identification?.identifiedAt ?? v.identification?.capturedAt
  return {
    occurrenceID: occurrenceId(v.tagId),
    basisOfRecord: prefs.basisOfRecord,
    institutionCode: prefs.institutionCode.trim(),
    collectionCode: prefs.collectionCode.trim(),
    catalogNumber: v.custody?.catalogNumber ?? '',
    materialEntityID: `SpeciMap:${v.tagId}`,
    materialEntityRemarks: entityRemarks(item),
    otherCatalogNumbers: `SpeciMap:${v.tagId}`,
    individualCount: String(isMixed(item) ? v.individualCount : (item.balance?.remaining[0] ?? v.individualCount)),
    eventID: e ? eventId(e.id) : '',
    parentEventID: e?.parentEventId ? eventId(e.parentEventId) : '',
    fieldNumber: e?.fieldNumber ?? '',
    recordedBy: e?.recordedBy || item.collector || prefs.recordedBy.trim(),
    eventDate: when?.iso ?? '',
    year: when ? String(when.y) : '',
    month: when ? String(when.m) : '',
    day: when ? String(when.d) : '',
    samplingProtocol: e?.samplingProtocol ?? '',
    samplingEffort: e?.samplingEffort ?? '',
    habitat: e?.habitat ?? '',
    eventRemarks: e?.eventRemarks ?? '',
    fieldNotes: (item.fieldNotes ?? []).join(' | '),
    countryCode: e?.countryCode ?? '',
    stateProvince: e?.stateProvince ?? '',
    county: e?.county ?? '',
    waterBody: e?.waterBody ?? '',
    locality: e?.locality ?? '',
    decimalLatitude: first ? first.lat.toFixed(6) : '',
    decimalLongitude: first ? first.lng.toFixed(6) : '',
    geodeticDatum: first ? 'WGS84' : '',
    coordinateUncertaintyInMeters:
      first?.gpsAccuracyM != null ? String(Math.max(1, Math.round(first.gpsAccuracyM))) : '',
    ...depthTerms(sampledDepth(e?.fieldData)),
    georeferenceProtocol: first ? 'Phone GPS at time of capture (SpeciMap)' : '',
    georeferenceRemarks: georef.join('; '),
    scientificName: species,
    verbatimIdentification: species,
    taxonRank: taxon?.rank ?? '',
    taxonID: taxon ? `https://www.inaturalist.org/taxa/${taxon.id}` : '',
    taxonRemarks: remarks.join('; '),
    kingdom: c.kingdom ?? '',
    phylum: c.phylum ?? '',
    class: c.class ?? '',
    order: c.order ?? '',
    family: c.family ?? '',
    genus: c.genus ?? '',
    identifiedBy: species ? item.identifier || prefs.recordedBy.trim() : '',
    dateIdentified: species && identifiedAt ? localIso(identifiedAt, tz(identifiedAt)).iso : '',
    preparations: prefs.basisOfRecord === 'HumanObservation' ? 'photograph' : '',
    associatedMedia: photos.map((p) => p.fileName).join(' | '),
    associatedReferences: shared ? `https://www.inaturalist.org/observations/${shared}` : '',
    occurrenceRemarks: v.captures
      .map((r) => r.notes.trim())
      .filter((n, i, all) => n && all.indexOf(n) === i)
      .join(' | '),
  }
}

/** A mixed lot's rows are numbered: <specimen URL>#<n>, one per species. */
export function occurrenceRowId(tagId: string, part: number | null): string {
  return part ? `${occurrenceId(tagId)}#${part}` : occurrenceId(tagId)
}

const isMixed = (item: ExportItem) => item.specimen.kind === 'mixed_lot' && item.specimen.composition.length > 0

/**
 * The occurrence rows for one tag: one row for a specimen; for a mixed lot,
 * one row per species, sharing the lot's materialEntityID, event and photos.
 * Fish sorted out of a lot have their own rows, so a lot counts only what is
 * left in it, and a species with none left has no row.
 */
export function occurrenceRows(
  item: ExportItem,
  prefs: ExportPrefs,
  tz: (iso: string) => number = offsetAt,
): Row<typeof OCCURRENCE_COLUMNS>[] {
  if (item.specimen.kind === 'edna_filter') return [] // see filterRow
  const base = occurrenceRow(item, prefs, tz)
  const left = item.balance?.remaining
  if (!isMixed(item)) return left?.[0] === 0 ? [] : [base]
  const v = item.specimen
  return v.composition.flatMap((p, i) => {
    if (left?.[i] === 0) return []
    const c = item.partClassifications?.[i] ?? {}
    return [{
      ...base,
      occurrenceID: occurrenceRowId(v.tagId, i + 1),
      individualCount: String(left?.[i] ?? p.count),
      scientificName: p.name,
      verbatimIdentification: p.name,
      taxonRank: p.taxon?.rank ?? '',
      taxonID: p.taxon ? `https://www.inaturalist.org/taxa/${p.taxon.id}` : '',
      taxonRemarks: `Part ${i + 1} of ${v.composition.length} of mixed lot SpeciMap:${v.tagId}`,
      kingdom: c.kingdom ?? '',
      phylum: c.phylum ?? '',
      class: c.class ?? '',
      order: c.order ?? '',
      family: c.family ?? '',
      genus: c.genus ?? '',
    }]
  })
}

export function multimediaRows(
  item: ExportItem,
  prefs: ExportPrefs,
  tz: (iso: string) => number = offsetAt,
): Row<typeof MULTIMEDIA_COLUMNS>[] {
  const { specimen: v, photos } = item
  if (v.kind === 'edna_filter') return []
  const created = localIso(v.first.capturedAt, tz(v.first.capturedAt)).iso
  const me = prefs.recordedBy.trim()
  // A mixed lot's photos show the whole jar: linked to its first row. A lot
  // that was sorted out completely has no row of its own to link to.
  const linked = occurrenceRows(item, prefs, tz)[0]?.occurrenceID ?? ''
  return photos.map((p, i) => ({
    occurrenceID: linked,
    type: 'StillImage',
    format: 'image/jpeg',
    identifier: p.fileName,
    title: `${formatTagId(v.tagId)} photo ${i + 1}`,
    description: `${p.width} x ${p.height} px; ${
      p.fullRes ? 'camera original' : 'reduced to 2048 px long edge'
    }`,
    created,
    creator: p.creator || me,
    license: LICENSE_URL[prefs.license],
    rightsHolder: prefs.license === 'CC0-1.0' ? '' : p.creator || me,
  }))
}

/** One row per eDNA filter. Not an occurrence: nothing has been detected yet. */
export const FILTER_COLUMNS = [
  'materialSampleID', 'materialSampleType', 'sampleSizeValue', 'sampleSizeUnit', 'eventID', 'parentEventID', 'fieldNumber', 'recordedBy', 'eventDate',
  'countryCode', 'stateProvince', 'county', 'waterBody', 'locality',
  'decimalLatitude', 'decimalLongitude', 'geodeticDatum', 'coordinateUncertaintyInMeters',
  'minimumDepthInMeters', 'maximumDepthInMeters', 'verbatimDepth',
  'catalogNumber', 'associatedMedia', 'materialSampleRemarks',
] as const

export function filterRow(item: ExportItem, prefs: ExportPrefs, tz: (iso: string) => number = offsetAt): Row<typeof FILTER_COLUMNS> {
  // The terms it shares with a specimen mean the same here.
  const o = occurrenceRow(item, prefs, tz)
  const same = Object.fromEntries(FILTER_COLUMNS.map((k) => [k, (o as Record<string, string>)[k] ?? ''])) as Row<typeof FILTER_COLUMNS>
  const at = item.specimen.first.capturedAt
  return {
    ...same,
    // When this filter was taken, not the whole event's interval.
    eventDate: localIso(at, tz(at)).iso,
    materialSampleID: `SpeciMap:${item.specimen.tagId}`,
    materialSampleType: 'eDNA filter',
    sampleSizeValue: item.specimen.volumeMl == null ? '' : String(item.specimen.volumeMl),
    sampleSizeUnit: item.specimen.volumeMl == null ? '' : 'mL',
    materialSampleRemarks: o.occurrenceRemarks,
  }
}

export function subsampleExportRow(
  s: LocalSubsample,
  prefs: ExportPrefs,
  /** The specimen or lot it ultimately came from, and that one's occurrence. */
  source: { tagId: string; occurrenceID: string },
  tz: (iso: string) => number = offsetAt,
  /** Who took it, if a teammate did. */
  collector = '',
): Row<typeof SUBSAMPLE_COLUMNS> {
  return {
    materialSampleID: `SpeciMap:${s.tagId}`,
    relationshipOfResource: 'subsample of',
    materialEntityID: `SpeciMap:${source.tagId}`,
    occurrenceID: source.occurrenceID,
    materialSampleType: s.sampleType,
    preparations: s.preservation,
    eventID: s.eventId ? eventId(s.eventId) : '',
    eventDate: localIso(s.collectedAt, tz(s.collectedAt)).iso,
    recordedBy: collector || prefs.recordedBy.trim(),
    materialSampleRemarks: s.remarks,
  }
}

export function locationCheckRow(
  s: LocalScan,
  tz: (iso: string) => number = offsetAt,
): Row<typeof LOCATION_CHECK_COLUMNS> {
  return {
    materialEntityID: `SpeciMap:${s.tagId}`,
    checkedAt: localIso(s.scannedAt, tz(s.scannedAt)).iso,
    decimalLatitude: s.lat != null ? s.lat.toFixed(6) : '',
    decimalLongitude: s.lng != null ? s.lng.toFixed(6) : '',
    coordinateUncertaintyInMeters: s.gpsAccuracyM != null ? String(Math.max(1, Math.round(s.gpsAccuracyM))) : '',
    verbatimLocality: s.place,
  }
}

/** RFC 4180 CSV (CRLF line ends; quotes only where needed). */
export function toCsv<C extends readonly string[]>(columns: C, rows: Row<C>[]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const lines = [columns.join(','), ...rows.map((row) => columns.map((c: C[number]) => cell(row[c] ?? '')).join(','))]
  return lines.join('\r\n') + '\r\n'
}

/** Higher classification from iNaturalist taxon ancestry. */
export function classificationFrom(ancestors: { rank: string; name: string }[]): Classification {
  const out: Classification = {}
  for (const a of ancestors) {
    if (['kingdom', 'phylum', 'class', 'order', 'family', 'genus'].includes(a.rank)) {
      out[a.rank as keyof Classification] = a.name
    }
  }
  return out
}
