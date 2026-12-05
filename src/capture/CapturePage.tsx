import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { stashResumeTag } from '../auth/resume'
import { db, type Taxon } from '../db/schema'
import { REUSE_HOURS, REUSE_METRES, distanceMetres } from '../specimens/view'
import { getActiveEvent } from '../events/store'
import { alreadyHave } from '../outings/list'
import { eventForCapture, getActiveOuting, outingTitle } from '../outings/store'
import { useTeam } from '../outings/useTeam'
import { getPrefs } from '../lib/prefs'
import { rememberLastSpecimen } from '../tags/rank'
import { addDraftPhoto, appendToRecord, finalizeRecord } from '../db/drafts'
import SpeciesInput from '../components/SpeciesInput'
import { requestInatShare } from '../db/drafts'
import { setVolume } from '../specimens/store'
import { fromMl, toMl } from '../specimens/volume'
import VolumeInput from '../specimens/VolumeInput'
import { inatConfigured, setInatPrefs } from '../inat/auth'
import { useInatAccount, useInatPrefs } from '../inat/InatSettings'
import { formatTagId, parseTagId } from '../lib/tagid'
import LocationPicker, { type LatLng } from '../map/LocationPicker'
import { syncEngine } from '../sync/triggers'
import CameraView, { type CapturedPhoto } from './CameraView'
import { useGeoWatch } from './useGeoWatch'

type Step = 'camera' | 'confirm-blurry' | 'confirm-tag' | 'location' | 'saved'

/**
 * The capture flow: /s/:tagId → camera → tag confirmation → map → saved.
 * Happy path is 3 taps: shutter → "matches" → "save". The captured photo is
 * written to IndexedDB as a draft immediately, so navigation can't lose it.
 */
export default function CapturePage({ hint }: { /** Shown on the camera until the first photo. */ hint?: React.ReactNode } = {}) {
  const params = useParams<{ tagId: string }>()
  const navigate = useNavigate()
  const { session, loading } = useAuth()

  const [manualEntry, setManualEntry] = useState('')
  const [manualError, setManualError] = useState<string | null>(null)
  const [tagId, setTagId] = useState<string | null>(() =>
    parseTagId(params.tagId ?? ''),
  )
  const [step, setStep] = useState<Step>('camera')
  const [recordId] = useState(() => crypto.randomUUID())
  const [photos, setPhotos] = useState<CapturedPhoto[]>([])
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [location, setLocation] = useState<LatLng | null>(null)
  const [locationAdjusted, setLocationAdjusted] = useState(false)
  const [notes, setNotes] = useState('')
  // null = untouched: on a rescan the box shows the record's existing species.
  const [speciesInput, setSpeciesInput] = useState<{ name: string; taxon: Taxon | null } | null>(
    null,
  )
  const onSpecies = (name: string, taxon: Taxon | null) => setSpeciesInput({ name, taxon })
  const [savedStatus, setSavedStatus] = useState<'synced' | 'queued' | null>(null)
  const capturedAtRef = useRef<string | null>(null)

  // Until it is saved: a quick user reaches the last page before a cold GPS
  // has its first fix, and can't save without one.
  const geo = useGeoWatch(step !== 'saved')

  // One capture per tag per collector: if this collector already recorded
  // it, this capture adds photos and notes to the earliest such capture --
  // unless they say it's a different fish (a reused tag), which records a
  // separate capture that the specimen page then flags for review.
  const userId = session?.user.id
  const [separate, setSeparate] = useState(false)
  const previousCapture = useLiveQuery(
    async () =>
      tagId && userId
        ? (await db.records.where('tagId').equals(tagId).sortBy('capturedAt')).find(
            (r) => r.collectorId === userId && r.id !== recordId,
          )
        : undefined,
    [tagId, userId, recordId],
  )
  const existingRecord = separate ? undefined : previousCapture
  // New captures join the event started by the last field sheet scanned.
  const activeEvent = useLiveQuery(() => getActiveEvent(), [], null)
  const outing = useLiveQuery(async () => {
    const o = await getActiveOuting()
    return o ? { id: o.id, title: outingTitle(await db.events.get(o.id), o) } : null
  }, [], null)
  // After saving: a nudge while the event has no field notes yet.
  const notesFor = useLiveQuery(async () => {
    const id = (await db.records.get(recordId))?.eventId
    const e = id ? await db.events.get(id) : undefined
    return e && e.createdBy === userId && !e.fieldData?.length ? e.id : null
  }, [recordId, userId, savedStatus], null)
  const team = useTeam(outing?.id, userId)
  const hereNow = geo.fix ? { lat: geo.fix.lat, lng: geo.fix.lng } : null
  // Where the map opens while there is no GPS position.
  const lastPlace = useLiveQuery(async () => {
    const r = await db.records.orderBy('capturedAt').filter((r) => r.status !== 'draft').last()
    return r ? { lat: r.lat, lng: r.lng } : null
  }, [], null)
  const farFromPrevious =
    !!previousCapture &&
    (Date.now() - Date.parse(previousCapture.capturedAt) > REUSE_HOURS * 3_600_000 ||
      (!!hereNow && distanceMetres(previousCapture, hereNow) > REUSE_METRES))

  // A mixed lot's species are listed on its page, not typed at capture.
  const kind = useLiveQuery(async () => (tagId ? (await db.specimens.get(tagId))?.kind : undefined), [tagId])
  const mixedLot = kind === 'mixed_lot'
  // An eDNA filter: the photo is of its serial number, and it has no species.
  const filter = kind === 'edna_filter'
  const [volume, setVolumeEntry] = useState(() => fromMl(null))

  const pending = useLiveQuery(
    () => db.records.where('status').anyOf('queued', 'syncing', 'error').count(),
    [],
    0,
  )

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const onCapture = useCallback(
    (photo: CapturedPhoto) => {
      capturedAtRef.current ??= new Date().toISOString()
      // Draft-persist immediately: back-nav can never lose a shot.
      void addDraftPhoto({
        recordId,
        blob: photo.blob,
        width: photo.width,
        height: photo.height,
      })
      setPhotos((prev) => [...prev, photo])
      setPreviewUrl((old) => {
        if (old) URL.revokeObjectURL(old)
        return URL.createObjectURL(photo.blob)
      })
      const blurry = photo.focusScore != null && photo.focusScore < 50
      setStep(blurry ? 'confirm-blurry' : 'confirm-tag')
    },
    [recordId],
  )

  const bestFocus = useMemo(
    () =>
      photos.reduce<number | null>(
        (best, p) =>
          p.focusScore == null ? best : Math.max(best ?? -Infinity, p.focusScore),
        null,
      ),
    [photos],
  )

  async function retake() {
    // Keep the record draft but drop the last photo.
    const last = await db.photos.where('recordId').equals(recordId).last()
    if (last) await db.photos.delete(last.id)
    setPhotos((prev) => prev.slice(0, -1))
    setStep('camera')
  }

  const species = speciesInput ? speciesInput.name : (existingRecord?.species ?? '')
  const taxon = speciesInput ? speciesInput.taxon : (existingRecord?.taxon ?? null)
  const had = team ? alreadyHave(team.species, species, tagId) : null
  const teamHas = had && (
    <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      The team already has <i>{had.name}</i> ({had.individuals}, from {had.collectors.join(', ')}).{' '}
      <Link to={`/specimen/${had.specimens[0].tagId}`} className="underline">
        View
      </Link>
    </p>
  )
  const inatAccount = useInatAccount()
  const inatPrefs = useInatPrefs()
  const canShare = inatConfigured() && !!inatAccount && !filter
  const alreadyShared = !!existingRecord?.inat
  const shareToInat = canShare && !alreadyShared && inatPrefs.shareOnCapture


  const inatToggle =
    canShare && !alreadyShared ? (
      <label className="flex items-center gap-3 rounded-lg border border-slate-300 bg-sky-50 px-4 py-3 text-sm">
        <input
          type="checkbox"
          checked={inatPrefs.shareOnCapture}
          onChange={(e) => void setInatPrefs({ shareOnCapture: e.target.checked })}
          className="h-5 w-5 accent-teal-700"
        />
        Also share to iNaturalist
      </label>
    ) : null

  async function save(where: LatLng) {
    if (!tagId || !session) return
    if (existingRecord) {
      await appendToRecord(
        existingRecord.id,
        recordId,
        notes,
        speciesInput ? species : '',
        taxon,
      )
    } else {
      const [{ recordedBy }, { fieldNumberPrefix }] = await Promise.all([getPrefs('exportPrefs'), getPrefs('collectorPrefs')])
      const eventId = await eventForCapture(
        { userId: session.user.id, recordedBy, fieldNumberPrefix },
        { ...where, accuracyM: geo.fix?.accuracyM ?? 100 },
      )
      await finalizeRecord({
        id: recordId,
        tagId,
        collectorId: session.user.id,
        lat: where.lat,
        lng: where.lng,
        gpsAccuracyM: geo.fix?.accuracyM ?? null,
        locationAdjusted,
        capturedAt: capturedAtRef.current ?? new Date().toISOString(),
        notes,
        species,
        taxon,
        eventId,
        focusScore: bestFocus,
      })
      const ml = filter ? toMl(volume) : null
      if (ml != null) await setVolume(tagId, ml)
    }
    await rememberLastSpecimen(tagId)
    if (shareToInat) {
      await requestInatShare(existingRecord?.id ?? recordId, inatPrefs.geoprivacy)
    }
    setStep('saved')
    setSavedStatus('queued')
    if (navigator.onLine) {
      const summary = await syncEngine.kick()
      const mine = await db.records.get(existingRecord?.id ?? recordId)
      if (summary.synced > 0 && mine?.status === 'synced') setSavedStatus('synced')
    }
  }

  // ---- Guards ----------------------------------------------------------

  if (loading) {
    return <Centered>Loading…</Centered>
  }

  if (!session) {
    if (tagId) stashResumeTag(tagId)
    return (
      <Centered>
        <div className="flex flex-col items-center gap-4 p-6 text-center">
          <h1 className="text-xl font-bold">
            Tag {tagId ? formatTagId(tagId) : ''} scanned
          </h1>
          <p className="text-sm text-slate-600">
            Sign in once to record specimens. After that, capturing works
            offline in the field.
          </p>
          <Link
            to="/auth"
            className="rounded-lg bg-teal-700 text-white px-5 py-3 font-semibold"
          >
            Sign in
          </Link>
        </div>
      </Centered>
    )
  }

  if (!tagId) {
    return (
      <Centered>
        <form
          className="flex w-full max-w-sm flex-col gap-3 p-6"
          onSubmit={(e) => {
            e.preventDefault()
            const parsed = parseTagId(manualEntry)
            if (parsed) {
              setManualError(null)
              setTagId(parsed)
              navigate(`/s/${parsed}`, { replace: true })
            } else {
              setManualError(
                'That does not look like a valid tag — check the number and its last (check) character.',
              )
            }
          }}
        >
          <h1 className="text-xl font-bold">Unrecognized tag</h1>
          <p className="text-sm text-slate-600">
            The scanned code is not a valid SpeciMap tag. You can enter the
            printed tag number manually:
          </p>
          <input
            value={manualEntry}
            onChange={(e) => setManualEntry(e.target.value)}
            placeholder="7Q4M-K2XR-C"
            autoCapitalize="characters"
            className="rounded-lg border border-slate-300 bg-sky-50 px-4 py-3 text-center font-mono text-lg"
          />
          {manualError && <p className="text-sm text-red-700">{manualError}</p>}
          <button className="rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold">
            Open tag
          </button>
        </form>
      </Centered>
    )
  }

  // ---- Steps -----------------------------------------------------------

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex items-center justify-between bg-sky-50 px-4 py-2">
        <span className="flex flex-col">
          <span className="font-mono text-lg font-bold">{formatTagId(tagId)}</span>
          {(outing || activeEvent) && !existingRecord && (
            <span className="text-xs text-teal-700">
              {outing ? `Shared: ${outing.title}` : `Event ${activeEvent!.fieldNumber || formatTagId(activeEvent!.id)}`}
            </span>
          )}
        </span>
        <span className="text-xs text-slate-600">
          {geo.fix
            ? `GPS ±${Math.round(geo.fix.accuracyM)}m`
            : geo.error
              ? 'GPS unavailable'
              : 'GPS acquiring…'}
        </span>
      </header>

      {previousCapture && step === 'camera' && (
        <div className="bg-sky-100 px-4 py-2 text-sm text-sky-900">
          This tag is already recorded — new photos will be added to that
          record.{' '}
          <Link className="underline" to={`/specimen/${previousCapture.tagId}`}>
            View
          </Link>
        </div>
      )}

      {hint && step === 'camera' && photos.length === 0 && !previousCapture && hint}
      {step === 'camera' && <CameraView onCapture={onCapture} {...(filter ? { prompt: "Photograph the manufacturer's serial number" } : {})} />}

      {step === 'confirm-blurry' && previewUrl && (
        <div className="flex flex-1 flex-col">
          <img src={previewUrl} className="min-h-0 flex-1 object-contain" />
          <div className="flex flex-col gap-3 p-4">
            <p className="text-center font-semibold text-amber-800">
              This photo looks blurry.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => void retake()}
                className="flex-1 rounded-lg bg-slate-200 px-4 py-3 font-semibold"
              >
                Retake
              </button>
              <button
                onClick={() => setStep('confirm-tag')}
                className="flex-1 rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold"
              >
                Keep anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {step === 'confirm-tag' && previewUrl && (
        <div className="flex flex-1 flex-col">
          <img src={previewUrl} className="min-h-0 flex-1 object-contain" />
          <div className="flex flex-col gap-3 p-4">
            <p className="text-center">
              {filter ? (
                'Can you read the serial number in your photo?'
              ) : (
                <>
                  Does the physical tag in your photo read{' '}
                  <span className="font-mono text-lg font-bold">
                    {formatTagId(tagId)}
                  </span>
                  ?
                </>
              )}
            </p>
            <button
              onClick={() => setStep('location')}
              className="rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold"
            >
              {filter ? 'Yes, it is readable' : 'Yes, it matches'}
            </button>
            <div className="flex gap-3">
              <button
                onClick={() => void retake()}
                className="flex-1 rounded-lg bg-slate-200 px-4 py-3"
              >
                Retake
              </button>
              <button
                onClick={() => setStep('camera')}
                className="flex-1 rounded-lg bg-slate-200 px-4 py-3"
              >
                Add another photo
              </button>
              <button
                onClick={() => {
                  setTagId(null)
                  setManualEntry('')
                }}
                className="flex-1 rounded-lg bg-slate-200 px-4 py-3"
              >
                Wrong tag
              </button>
            </div>
          </div>
        </div>
      )}

      {step === 'location' && existingRecord && (
        <div className="flex flex-1 flex-col justify-center gap-3 p-4">
          <p className="text-center text-sm text-slate-600">
            Adding {photos.length} photo{photos.length > 1 ? 's' : ''} to the
            record from {new Date(existingRecord.capturedAt).toLocaleString()}.
            Its original time and location are kept.
          </p>
          {farFromPrevious && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              This tag was first recorded{' '}
              {new Date(existingRecord.capturedAt).toLocaleDateString()}
              {hereNow &&
                `, ${(distanceMetres(existingRecord, hereNow) / 1000).toFixed(1)} km from here`}
              . If this is a different fish, the tag has been reused.
              <button
                onClick={() => setSeparate(true)}
                className="mt-2 block rounded bg-slate-200 px-3 py-1.5 font-semibold"
              >
                Different fish: record separately
              </button>
            </div>
          )}
          {!filter && (
            <SpeciesInput
              value={species}
              taxon={taxon}
              onChange={onSpecies}
              className="rounded-lg border border-slate-300 bg-sky-50 px-4 py-3"
            />
          )}
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes to add (optional)"
            className="rounded-lg border border-slate-300 bg-sky-50 px-4 py-3"
          />
          {inatToggle}
          <button
            onClick={() =>
              void save({ lat: existingRecord.lat, lng: existingRecord.lng })
            }
            className="rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold"
          >
            Add to record
          </button>
        </div>
      )}

      {step === 'location' && !existingRecord && (
        <div className="flex flex-1 flex-col">
          {(() => {
            const value = location ?? hereNow
            return (
              <>
                <LocationPicker
                  value={value}
                  start={lastPlace}
                  gps={location ? null : hereNow}
                  accuracyM={locationAdjusted ? null : geo.fix?.accuracyM}
                  onChange={(next) => {
                    setLocation(next)
                    setLocationAdjusted(true)
                  }}
                  className="min-h-56 flex-1"
                />
                <div className="flex flex-col gap-3 p-4">
                  <p className="text-center text-sm text-slate-600">
                    {geo.fix
                      ? `GPS ±${Math.round(geo.fix.accuracyM)}m — drag the pin to adjust`
                      : geo.error
                        ? 'No GPS fix yet — still trying. Or tap the map where you are.'
                        : 'Getting your location… Or tap the map where you are.'}
                  </p>
                  <p className="text-center font-mono text-xs text-slate-600">
                    {value ? `${value.lat.toFixed(6)}, ${value.lng.toFixed(6)}` : 'No location yet'}
                  </p>
                  {mixedLot ? (
                    <p className="text-center text-sm text-slate-600">Mixed lot: list its species on the next page.</p>
                  ) : filter ? (
                    <VolumeInput value={volume} onChange={setVolumeEntry} />
                  ) : (
                    <SpeciesInput
                      value={species}
                      taxon={taxon}
                      onChange={onSpecies}
                      className="rounded-lg border border-slate-300 bg-sky-50 px-4 py-3"
                    />
                  )}
                  {teamHas}
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Notes (optional)"
                    className="rounded-lg border border-slate-300 bg-sky-50 px-4 py-3"
                  />
          {inatToggle}
                  <button
                    onClick={() => value && void save(value)}
                    disabled={!value || (filter && toMl(volume) === undefined)}
                    className="rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold disabled:opacity-50"
                  >
                    Save record
                  </button>
                </div>
              </>
            )
          })()}
        </div>
      )}

      {step === 'saved' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="text-5xl">✓</div>
          <h1 className="text-xl font-bold">{filter ? 'eDNA filter saved' : 'Saved'}</h1>
          <p className="text-sm text-slate-600">
            {savedStatus === 'synced'
              ? 'Uploaded to your collection.'
              : `Queued — will upload when online${pending ? ` (${pending} pending)` : ''}.`}
          </p>
          {mixedLot && (
            <Link to={`/specimen/${tagId}`} className="rounded-lg bg-teal-700 text-white px-5 py-3 font-semibold">
              List the species in this lot
            </Link>
          )}
          {notesFor && (
            <Link to={`/event/${notesFor}`} className="text-sm text-teal-700 underline">
              Add field notes (optional)
            </Link>
          )}
          <div className="flex gap-3">
            <Link to="/" className="rounded-lg bg-slate-200 px-5 py-3">
              Done
            </Link>
            <div className="rounded-lg bg-teal-700 text-white px-5 py-3 font-semibold">
              Scan the next tag with your camera
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center">{children}</div>
  )
}
