/**
 * Wires the sync engine to its trigger events. Foreground triggers are the
 * baseline (iOS has no Background Sync API); the Background Sync
 * registration in the service worker is a Chromium-only bonus.
 */
import { db } from '../db/schema'
import { supabase } from '../lib/supabase'
import { SyncEngine } from './engine'
import { mergeRemote } from './pull'
import {
  eventTransport,
  fetchRemoteSpecimens,
  specimenTransport,
  boxTransport,
  scanTransport,
  subsampleTransport,
  supabaseTransport,
  pullPrintedFormats,
} from './supabaseTransport'
import { EventSyncRunner } from '../events/sync'
import { SubsampleSyncRunner } from '../subsamples/sync'
import { ScanSyncRunner } from '../scans/sync'
import { BoxSyncRunner, PlacementSyncRunner } from '../boxes/sync'
import { pullSpecimens, pushSpecimens } from '../specimens/store'
import { inatShareRunner } from '../inat/share'
import { taxonResolver } from '../taxa/resolver'
import { incomingTransfers, refreshMemberships } from '../custody/api'
import { getPrefs } from '../lib/prefs'
import { outingTransport } from '../outings/api'
import { getActiveOuting } from '../outings/store'
import { pullTemplates } from '../notes/store'
import { pullPlans } from '../plans/api'
import { pushJoins, refreshOutings } from '../outings/sync'

export const syncEngine = new SyncEngine(db, supabaseTransport)
export const eventSync = new EventSyncRunner(db, eventTransport)
export const subsampleSync = new SubsampleSyncRunner(db, subsampleTransport)
export const scanSync = new ScanSyncRunner(db, scanTransport)
export const boxSync = new BoxSyncRunner(db, boxTransport)
export const placementSync = new PlacementSyncRunner(db, boxTransport)

let running: Promise<void> | null = null
let queued: Promise<void> | null = null

/**
 * Push queued records, then pull records captured on other devices. One at a
 * time: a call during a sync gets a fresh one right after it.
 */
export function syncAll(): Promise<void> {
  if (!running) {
    running = syncOnce().finally(() => {
      running = null
    })
    return running
  }
  queued ??= running
    .catch(() => {})
    .then(() => {
      queued = null
      return syncAll()
    })
  return queued
}

async function syncOnce(): Promise<void> {
  const signedIn = (await supabase.auth.getSession()).data.session
  // Join teams first, so notes upload with their link to the outing.
  if (signedIn) {
    try {
      await pushJoins(signedIn.user.id, outingTransport, db)
    } catch (err) {
      console.warn('Joining events failed', err)
    }
  }
  try {
    await eventSync.kick()
  } catch (err) {
    console.warn('Event sync failed', err)
  }
  await syncEngine.kick()
  const { data } = await supabase.auth.getSession()
  if (!data.session) return
  // Collections first: joining one (from an invitation) changes what we can read.
  try {
    const userId = data.session.user.id
    const { recordedBy } = await getPrefs('exportPrefs')
    if (recordedBy.trim()) {
      await supabase.from('profiles').update({ display_name: recordedBy.trim() }).eq('id', userId)
    }
    const orgs = await refreshMemberships(userId)
    const incoming = await incomingTransfers(userId, orgs)
    await db.meta.put({ key: 'incomingTransfers', value: incoming.length })
  } catch (err) {
    console.warn('Refreshing collections failed', err)
  }
  try {
    await refreshOutings(data.session.user.id, outingTransport, db)
    await pullPlans()
    await pullTemplates()
    await pullPrintedFormats(data.session.user.id)
  } catch (err) {
    console.warn('Refreshing teams failed', err)
  }
  try {
    const syncedBeforeFetch = new Set(
      await db.records.where('status').equals('synced').primaryKeys(),
    )
    await mergeRemote(db, await fetchRemoteSpecimens(), {
      collectorId: data.session.user.id,
      syncedBeforeFetch,
    })
    await db.meta.put({ key: 'lastTeamPull', value: new Date().toISOString() })
  } catch (err) {
    console.warn('Pulling remote records failed', err)
  }
  try {
    await eventSync.pull(data.session.user.id)
  } catch (err) {
    console.warn('Pulling events failed', err)
  }
  // Subsamples, after the captures of their parent specimens.
  try {
    await subsampleSync.kick()
    await subsampleSync.pull()
  } catch (err) {
    console.warn('Subsample sync failed', err)
  }
  // Boxes, then what's in them (after the items' own records).
  try {
    await boxSync.kick()
    await boxSync.pull()
    await placementSync.kick()
    await placementSync.pull()
  } catch (err) {
    console.warn('Box sync failed', err)
  }
  try {
    await scanSync.kick()
    await scanSync.pull()
  } catch (err) {
    console.warn('Location check sync failed', err)
  }
  // Specimen-level fields (individual count, reviews), after the captures
  // that create their server rows.
  try {
    await pushSpecimens(specimenTransport)
    await pullSpecimens(specimenTransport)
  } catch (err) {
    console.warn('Specimen sync failed', err)
  }
  // Then the iNaturalist extras, after the records themselves are safe:
  // check unverified species names, and send optional shares.
  try {
    await taxonResolver.kick(data.session.user.id)
    await inatShareRunner.kick()
    await syncEngine.kick() // store any new observation ids on the server
  } catch (err) {
    console.warn('iNaturalist sharing failed', err)
  }
}

const TEAM_REFRESH_MS = 60_000

let wired = false

export function wireSyncTriggers(): void {
  if (wired) return
  wired = true

  const kick = () => {
    if (navigator.onLine) void syncAll()
  }

  window.addEventListener('online', kick)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick()
  })
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_IN') kick()
  })
  // On a team event, keep the team's list fresh while the app is open.
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !navigator.onLine) return
    void getActiveOuting().then((o) => {
      if (o) kick()
    })
  }, TEAM_REFRESH_MS)
  // App start.
  kick()
}
