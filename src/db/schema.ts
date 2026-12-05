/**
 * Local-first storage. These Dexie rows are the source of truth on-device:
 * capture always writes here first, and the sync engine mirrors rows up to
 * Supabase. Rows stay after syncing (status: 'synced') so the app works
 * fully offline.
 */
import type { NoteSheet, NoteTemplate } from '../notes/model'
import type { Footprint } from '../plans/geo'
import Dexie, { type EntityTable } from 'dexie'

export type SyncStatus = 'draft' | 'queued' | 'syncing' | 'synced' | 'error'

/** Ordered, idempotent sync steps; a record resumes at its stored step. */
export type SyncStep =
  | 'ensure-tag'
  | 'upsert-specimen'
  | 'upload-photos'
  | 'upsert-photo-rows'
  | 'done'

/**
 * One capture of a specimen: a collector's scan of a vial tag with photos,
 * GPS fix and identification. A specimen (dwc:MaterialEntity) is all the
 * captures of one tag; see LocalSpecimen and src/specimens/view.ts.
 * (Stored in the server's `specimens` table for historical reasons.)
 */
export interface LocalRecord {
  /** Client-generated UUID; the capture's PK on the server too (idempotent sync). */
  id: string
  tagId: string
  collectorId: string
  lat: number
  lng: number
  gpsAccuracyM: number | null
  locationAdjusted: boolean
  /** ISO timestamp of capture (device clock). */
  capturedAt: string
  notes: string
  /**
   * Species name entered by the collector (free text). Optional because
   * records created before this field existed don't have it.
   */
  species?: string
  /** dwc:dateIdentified: when `species` was last set (ISO). */
  identifiedAt?: string
  /**
   * The iNaturalist taxon `species` is linked to: picked from the lookup,
   * matched exactly, or confirmed by the collector. Null/absent = unverified.
   */
  taxon?: Taxon | null
  /**
   * A pending "did you mean" for an unverified name, found once online.
   * `for` is the species text it was looked up for; stale once that changes.
   * Local only (never synced).
   */
  taxonReview?: TaxonReview | null
  /** dwc:eventID of the collecting event this capture was made during. */
  eventId?: string
  /** Present once the collector asks to share this record to iNaturalist. */
  inat?: InatShare
  focusScore: number | null
  status: SyncStatus
  syncStep: SyncStep
  attempts: number
  /** Epoch ms before which the engine must not retry (backoff). */
  nextAttemptAt: number
  lastError: string | null
  clientMeta: Record<string, unknown>
}

/** An iNaturalist taxon (also the shape of the on-device taxon cache). */
export interface Taxon {
  id: number
  name: string
  rank: string
  commonName?: string | null
  /** e.g. 'Actinopterygii', 'Plantae'; for display only. */
  iconic?: string | null
}

export interface TaxonReview {
  for: string
  /**
   * Best matches, best first; empty = iNaturalist has nothing close.
   * `matched` is the name iNaturalist matched (scientific, synonym or common).
   */
  candidates: (Taxon & { matched?: string })[]
  /** The collector chose to keep the name as typed. */
  kept?: boolean
}

/** A cached taxon, indexed by the lower-case words of its names. */
export interface CachedTaxon extends Taxon {
  terms: string[]
  usedAt: number
}

export type InatGeoprivacy = 'open' | 'obscured' | 'private'

/** Optional sharing of a record to iNaturalist (see src/inat/share.ts). */
export interface InatShare {
  status: 'queued' | 'sharing' | 'shared' | 'error'
  /** Client-generated observation UUID: lets a retry find a half-done share. */
  uuid: string
  geoprivacy: InatGeoprivacy
  observationId: number | null
  /** Local photo ids already attached to the observation. */
  sharedPhotoIds: string[]
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

export interface LocalPhoto {
  /** Client-generated UUID; the photo PK on the server. */
  id: string
  recordId: string
  /** Null for photos pulled from the server; displayed via `storagePath`. */
  blob: Blob | null
  /** Storage path of a server-only photo (records captured on another device). */
  storagePath?: string
  width: number
  height: number
  bytes: number
  uploaded: 0 | 1
}

/**
 * Specimen-level fields (dwc:MaterialEntity), keyed by the vial tag.
 * A row exists only once something was set or pulled; defaults otherwise.
 */
export interface LocalSpecimen {
  tagId: string
  /** dwc:individualCount; >1 when the tag is on a lot. */
  individualCount: number
  /** Captures confirmed to be this specimen (clears "possible tag reuse"). */
  confirmedCaptureIds: string[]
  /** Its rank; 'specimen' (or none) is from older versions: see specimenKind. */
  kind?: SpecimenKind | 'specimen'
  /** A mixed lot's contents: one entry per species. */
  composition?: LotPart[]
  /** The lot this was sorted out of. */
  parentTagId?: string | null
  /** The identification by a holder who didn't capture it. */
  determination?: { species: string; taxon: Taxon | null; identifiedBy: string; identifiedAt: string } | null
  /** Water through an eDNA filter, in mL. Null = cleared or not recorded. */
  volumeMl?: number | null
  /** Custody, privacy and catalog number: set on the server only. */
  custody?: Custody
  /** 1 = changed here, not yet on the server. */
  dirty: 0 | 1
}

/**
 * Ranks of collected material (all dwc:MaterialEntity): a mixed lot is one
 * tag on a jar of several species, a sorted lot is several of one species.
 * An eDNA filter is no organism: it has no species, count or occurrence.
 */
export type SpecimenKind = 'individual' | 'sorted_lot' | 'mixed_lot' | 'edna_filter'

/** One species in a mixed lot. */
export interface LotPart {
  name: string
  taxon: Taxon | null
  count: number
}

export type Visibility = 'private' | 'shared' | 'public'

/** Who holds a specimen or subsample, and who may see it (server-managed). */
export interface Custody {
  custodianUser: string | null
  custodianOrg: string | null
  visibility: Visibility
  generalizePublic: boolean
  catalogNumber: string | null
}

/**
 * A collecting event (dwc:Event). Field-sheet events use the sheet's QR tag
 * as `id` (dwc:eventID). Location terms are set on the event so they're
 * entered once per site, not once per specimen.
 */
export interface LocalEvent {
  id: string
  tagId: string | null
  parentEventId: string | null
  /** A shared outing: the parent of each participant's own event. */
  isOuting?: boolean
  /** For a visit to a planned event: the plan, and what it copied from it. */
  planId?: string
  title?: string
  footprint?: Footprint
  surveyWidthM?: number
  /** Electronic field notes: templates filled in on this event. */
  fieldData?: NoteSheet[]
  createdBy: string
  fieldNumber: string
  recordedBy: string
  /** Start (ISO); `eventEnd` closes the dwc:eventDate interval. */
  eventDate: string
  eventEnd: string | null
  decimalLatitude: number | null
  decimalLongitude: number | null
  coordinateUncertaintyInMeters: number | null
  locality: string
  waterBody: string
  county: string
  stateProvince: string
  countryCode: string
  samplingProtocol: string
  samplingEffort: string
  habitat: string
  eventRemarks: string
  /** Bumped on every local edit; lets sync detect edits made mid-upload. */
  updatedAt: string
  status: 'queued' | 'syncing' | 'synced' | 'error'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

/** An event planned in advance. Made and changed online; kept here to prompt offline. */
export interface LocalPlan {
  id: string
  createdBy: string
  title: string
  /** Local dates, YYYY-MM-DD, inclusive. */
  startsOn: string
  endsOn: string
  /** A new event each day, or one for all the dates. */
  perDay: boolean
  footprint: Footprint
  decimalLatitude: number
  decimalLongitude: number
  coordinateUncertaintyInMeters: number | null
  surveyWidthM: number | null
  promptM: number
  nearby: boolean
  code: string
  locality: string
  waterBody: string
  county: string
  stateProvince: string
  countryCode: string
  habitat: string
  samplingProtocol: string
  eventRemarks: string
  /** Field note templates its team is offered first. */
  templates?: NoteTemplate[] | null
}

/** This user's place on a shared outing, and its joining settings. */
export interface LocalOuting {
  /** The outing's event id. */
  id: string
  /** 'joining'/'asking'/'starting' (a planned visit): not yet confirmed by the server. */
  status: 'owner' | 'member' | 'joining' | 'asking' | 'starting' | 'failed'
  /** For a planned visit: its plan and day (YYYY-MM-DD). */
  planId?: string
  visit?: string
  /** When asking to join: the teammate's field sheet that was scanned. */
  sheet?: string
  /** The secret in its QR code ('' until known). */
  code: string
  /** Whether people within `radiusM`, until `joinUntil`, are prompted to join. */
  nearby: boolean
  radiusM: number
  joinUntil: string | null
  /** Shown until the event itself has been pulled. */
  title: string
  at: string
  error: string | null
}

export interface LocalOutingPerson {
  /** `<eventId>:<userId>` */
  id: string
  eventId: string
  userId: string
  name: string
  status: 'owner' | 'member' | 'requested'
}

/** A photo of the completed field sheet (dwc:fieldNotes). */
export interface LocalEventPhoto {
  id: string
  eventId: string
  blob: Blob | null
  storagePath?: string
  width: number
  height: number
  bytes: number
  uploaded: 0 | 1
}

export interface CachedTag {
  id: string
  batchId: string | null
  seq: number | null
  /** The printed format (e.g. 'insert_2ml', 'fieldsheet'); suggests a rank. */
  format?: string | null
}

/**
 * A subsample (dwc:MaterialSample) taken from a specimen, e.g. a fin clip in
 * a 2 mL tube, keyed by its own tag. Any tag can be a subsample: the rank is
 * chosen when the tag is first scanned (src/tags/rank.ts).
 */
export interface LocalSubsample {
  tagId: string
  /** The tag it was taken from: a specimen, a lot, or another subsample. */
  parentTagId: string
  createdBy: string
  eventId: string | null
  sampleType: string
  preservation: string
  remarks: string
  collectedAt: string
  /** Custody, privacy and catalog number: set on the server only. */
  custody?: Custody
  updatedAt: string
  status: 'queued' | 'syncing' | 'synced' | 'error'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

/**
 * A location check: a rescan of a specimen or subsample tag after it was
 * collected, logging where and when it was seen. Never a capture, so it
 * doesn't change the collection record or count as tag reuse.
 */
export interface LocalScan {
  id: string
  tagId: string
  scannedBy: string
  scannedAt: string
  /** Null until the phone gets a GPS fix (or if it never does). */
  lat: number | null
  lng: number | null
  gpsAccuracyM: number | null
  /** Typed by the collector, e.g. "Range 4, shelf B". */
  place: string
  /** Removed by the collector; kept until the removal reaches the server. */
  deleted?: boolean
  updatedAt: string
  status: 'queued' | 'syncing' | 'synced' | 'error'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

/**
 * A storage container with its own tag: a 2 mL / 20 mL box (items at
 * A1-J10), a cardboard box of fixed specimens (numbered), a freezer rack
 * (boxes in numbered slots) or a museum shelf (boxes and racks, numbered).
 */
export interface LocalBox {
  tagId: string
  size: '20ml' | '2ml' | 'carton' | 'rack' | 'shelf'
  label: string
  capacity: number
  createdBy: string
  /** Custody and privacy: set on the server only. */
  custody?: Custody
  updatedAt: string
  status: 'queued' | 'syncing' | 'synced' | 'error'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

/** Where an item (specimen, lot or subsample) is stored: one box at a time. */
export interface LocalPlacement {
  itemTagId: string
  boxTagId: string
  position: string
  placedBy: string
  placedAt: string
  /** Taken out of the box; kept until the removal reaches the server. */
  deleted?: boolean
  updatedAt: string
  status: 'queued' | 'syncing' | 'synced' | 'error'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}

export interface MetaRow {
  key: string
  value: unknown
}

export class SpeciMapDB extends Dexie {
  records!: EntityTable<LocalRecord, 'id'>
  photos!: EntityTable<LocalPhoto, 'id'>
  tagCache!: EntityTable<CachedTag, 'id'>
  meta!: EntityTable<MetaRow, 'key'>
  taxa!: EntityTable<CachedTaxon, 'id'>
  specimens!: EntityTable<LocalSpecimen, 'tagId'>
  events!: EntityTable<LocalEvent, 'id'>
  eventPhotos!: EntityTable<LocalEventPhoto, 'id'>
  subsamples!: EntityTable<LocalSubsample, 'tagId'>
  scans!: EntityTable<LocalScan, 'id'>
  boxes!: EntityTable<LocalBox, 'tagId'>
  placements!: EntityTable<LocalPlacement, 'itemTagId'>
  outings!: EntityTable<LocalOuting, 'id'>
  outingPeople!: EntityTable<LocalOutingPerson, 'id'>
  plans!: EntityTable<LocalPlan, 'id'>
  templates!: EntityTable<NoteTemplate, 'id'>

  constructor(name = 'specimap') {
    super(name)
    this.version(1).stores({
      records: 'id, tagId, status, capturedAt, nextAttemptAt',
      photos: 'id, recordId, uploaded',
      tagCache: 'id',
      meta: 'key',
    })
    // v2: on-device cache of iNaturalist taxa for offline species lookup.
    this.version(2).stores({
      taxa: 'id, *terms, usedAt',
    })
    // v3: specimen-level fields, one row per vial tag.
    this.version(3).stores({
      specimens: 'tagId, dirty',
    })
    // v4: collecting events (field sheets) and their photos.
    this.version(4).stores({
      events: 'id, eventDate, status',
      eventPhotos: 'id, eventId, uploaded',
      records: 'id, tagId, status, capturedAt, nextAttemptAt, eventId',
    })
    // v5: subsamples (any tag can be one; rank chosen on first scan).
    this.version(5).stores({
      subsamples: 'tagId, parentTagId, status',
    })
    // v6: location checks (rescans after collection).
    this.version(6).stores({
      scans: 'id, tagId, status, scannedAt',
    })
    // v7: storage boxes and what's in them.
    this.version(7).stores({
      boxes: 'tagId, status',
      placements: 'itemTagId, boxTagId, status',
    })
    // v8: shared outings and who is on them.
    this.version(8).stores({
      outings: 'id, status',
      outingPeople: 'id, eventId',
    })
    // v9: events planned in advance.
    this.version(9).stores({ plans: 'id' })
    // v10: the user's own field note templates.
    this.version(10).stores({ templates: 'id' })
  }
}

export const db = new SpeciMapDB()
