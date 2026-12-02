import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { useGeoWatch } from '../capture/useGeoWatch'
import { db, type LocalEvent, type LocalEventPhoto, type LocalPhoto } from '../db/schema'
import {
  addEventPhoto,
  endEvent,
  getActiveEvent,
  openFieldSheet,
  resumeEvent,
  setActiveEvent,
  setEventLocationIfMissing,
  updateEvent,
} from '../events/store'
import { encodePhotoFile, keepOriginal } from '../lib/image'
import { localInput } from '../lib/localInput'
import { usePhotoUrl } from '../lib/photoUrl'
import { getPrefs, usePrefs } from '../lib/prefs'
import { formatTagId, parseTagId } from '../lib/tagid'
import LocationPicker from '../map/LocationPicker'
import { buildSpecimens } from '../specimens/view'
import { useTeam } from '../outings/useTeam'
import { getActiveOuting, outingTitle, setEventOuting } from '../outings/store'
import { eventSync } from '../sync/triggers'
import { tagRole } from '../tags/rank'
import PlanPrompt from '../plans/PlanPrompt'
import OutingPage from './OutingPage'

export const kick = () => void eventSync.kick()

/** /e/:tagId, the URL in a field sheet's QR code: opens or starts its event. */
export function FieldSheetScan() {
  const { tagId: raw } = useParams<{ tagId: string }>()
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const tagId = parseTagId(raw ?? '')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (loading || !session || !tagId) return
    void (async () => {
      try {
        const role = await tagRole(tagId)
        if (role === 'specimen' || role === 'subsample') {
          navigate(`/s/${tagId}`, { replace: true })
          return
        }
        const [{ recordedBy }, { fieldNumberPrefix }] = await Promise.all([
          getPrefs('exportPrefs'),
          getPrefs('collectorPrefs'),
        ])
        const outing = await getActiveOuting()
        const e = await openFieldSheet({ tagId, userId: session.user.id, recordedBy, fieldNumberPrefix, outingId: outing?.id })
        kick()
        navigate(`/event/${e.id}`, { replace: true })
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
  }, [loading, session, tagId, navigate])

  if (!tagId) return <Navigate to={`/s/${raw ?? ''}`} replace />
  if (!loading && !session) {
    stashResumePath(`/e/${tagId}`)
    return <Navigate to="/auth" replace />
  }
  return (
    <div className="flex min-h-full items-center justify-center p-6 text-slate-600">
      {error ?? 'Opening field sheet…'}
    </div>
  )
}

function SheetPhoto({ photo }: { photo: LocalEventPhoto }) {
  const url = usePhotoUrl(photo as unknown as LocalPhoto)
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      <img src={url} className="w-full rounded-lg object-cover" />
    </a>
  ) : (
    <div className="aspect-[3/4] w-full rounded-lg bg-white ring-1 ring-inset ring-slate-300" />
  )
}

type TextKey =
  | 'fieldNumber'
  | 'recordedBy'
  | 'locality'
  | 'waterBody'
  | 'county'
  | 'stateProvince'
  | 'countryCode'
  | 'samplingProtocol'
  | 'samplingEffort'
  | 'habitat'
  | 'eventRemarks'

/** A text field saved on blur; label is the Darwin Core term. */
export function Field({
  event,
  k,
  label,
  hint,
  placeholder,
  multiline,
}: {
  event: LocalEvent
  k: TextKey
  label: string
  hint?: string
  placeholder?: string
  multiline?: boolean
}) {
  const saved = event[k]
  const [value, setValue] = useState(saved)
  useEffect(() => setValue(saved), [saved])
  const save = () => {
    if (value.trim() !== saved) void updateEvent(event.id, { [k]: value.trim() }).then(kick)
  }
  const cls = 'rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500'
  return (
    <label className="flex flex-col gap-1">
      <span>
        {hint ?? label} {hint && <span className="text-xs text-slate-600">({label})</span>}
      </span>
      {multiline ? (
        <textarea value={value} rows={3} onChange={(e) => setValue(e.target.value)} onBlur={save} placeholder={placeholder} className={cls} />
      ) : (
        <input value={value} onChange={(e) => setValue(e.target.value)} onBlur={save} placeholder={placeholder} className={cls} />
      )}
    </label>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4 text-sm">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  )
}

/** /event/:id: a shared event, or one person's field notes. */
export default function EventPage() {
  const { id } = useParams<{ id: string }>()
  const shared = useLiveQuery(
    async () => !!id && (!!(await db.events.get(id))?.isOuting || !!(await db.outings.get(id))),
    [id],
  )
  if (shared === undefined) return null
  return shared ? <OutingPage key={id} id={id!} /> : <FieldNotesPage key={id} />
}

function FieldNotesPage() {
  const { id } = useParams<{ id: string }>()
  const { session } = useAuth()
  const { fullRes } = usePrefs('capturePrefs')
  const event = useLiveQuery(async () => (id ? ((await db.events.get(id)) ?? null) : null), [id])
  const active = useLiveQuery(() => getActiveEvent(), [], null)
  const photos = useLiveQuery(() => (id ? db.eventPhotos.where('eventId').equals(id).toArray() : []), [id], [])
  const specimens = useLiveQuery(async () => {
    if (!id) return []
    const captures = await db.records.where('eventId').equals(id).toArray()
    const tags = [...new Set(captures.map((c) => c.tagId))]
    // Whole specimens, including captures of them made outside the event.
    const all = await db.records.where('tagId').anyOf(tags).toArray()
    return buildSpecimens(all, (await db.specimens.bulkGet(tags)).filter((s) => !!s))
  }, [id])
  const mine = !!event && event.createdBy === session?.user.id
  const outings = useLiveQuery(async () => {
    const rows = await db.outings.filter((o) => o.status !== 'failed').toArray()
    const evs = await db.events.bulkGet(rows.map((o) => o.id))
    return rows.map((o, i) => ({ id: o.id, title: outingTitle(evs[i], o), date: evs[i]?.eventDate ?? o.at }))
  }, [], [])
  const team = useTeam(event?.parentEventId ?? undefined, session?.user.id)
  const needsFix = mine && event.decimalLatitude == null
  const geo = useGeoWatch(needsFix)

  useEffect(() => {
    if (event && mine && geo.fix) void setEventLocationIfMissing(event.id, geo.fix).then(kick)
  }, [event, mine, geo.fix])

  if (event === undefined) return null
  if (!event) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-3">
        <p className="text-slate-600">Event not found on this device.</p>
        <Link to="/" className="text-teal-700 underline">
          Events
        </Link>
      </div>
    )
  }
  const isActive = active?.id === event.id
  const parent = outings.find((o) => o.id === event.parentEventId)

  async function addSheetPhoto(file: File | undefined) {
    if (!file || !event) return
    await addEventPhoto(event.id, fullRes ? await keepOriginal(file) : await encodePhotoFile(file))
    kick()
  }

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Link to={parent ? `/event/${parent.id}` : '/'} className="text-sm text-slate-600 underline">
          ← {parent?.title ?? 'Events'}
        </Link>
        <span className="text-right">
          <span className="block text-lg font-bold">{event.fieldNumber || 'Event'}</span>
          {event.tagId && <span className="font-mono text-xs text-slate-600">eventID {formatTagId(event.tagId)}</span>}
        </span>
      </header>

      {event.status === 'error' && (
        <p className="rounded-lg bg-red-100 p-3 text-sm text-red-800">Upload failed: {event.lastError}</p>
      )}

      {!mine && (
        <p className="rounded-lg bg-sky-100 p-3 text-sm text-sky-900">
          These are {team?.nameOf(event.createdBy) ?? 'another collector'}'s field notes. Only they can change them.
        </p>
      )}

      {mine && <div
        className={`flex items-center justify-between gap-3 rounded-lg p-4 text-sm ${isActive ? 'bg-teal-100' : 'bg-sky-50'}`}
      >
        <span>
          {isActive
            ? 'Active: specimens you capture now join this event.'
            : event.eventEnd
              ? `Ended ${new Date(event.eventEnd).toLocaleString()}`
              : 'Not active on this phone.'}
        </span>
        {isActive ? (
          <button onClick={() => void endEvent(event.id).then(kick)} className="shrink-0 rounded bg-slate-200 px-3 py-1.5 font-semibold">
            End event
          </button>
        ) : event.eventEnd ? (
          <button onClick={() => void resumeEvent(event.id).then(kick)} className="shrink-0 rounded bg-slate-200 px-3 py-1.5 font-semibold">
            Resume
          </button>
        ) : (
          <button onClick={() => void setActiveEvent(event.id)} className="shrink-0 rounded bg-teal-700 text-white px-3 py-1.5 font-semibold">
            Make active
          </button>
        )}
      </div>}

      {mine && isActive && !event.parentEventId && (
        <PlanPrompt onJoined={(o) => void setEventOuting(event.id, o).then(() => setActiveEvent(event.id)).then(kick)} />
      )}

      {mine && outings.length > 0 && (
        <label className="flex flex-col gap-1 rounded-lg bg-sky-50 p-4 text-sm">
          <span>
            Part of shared event <span className="text-xs text-slate-600">(parentEventID)</span>
          </span>
          <select
            value={event.parentEventId ?? ''}
            onChange={(e) => void setEventOuting(event.id, e.target.value || null).then(kick)}
            className="rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2"
          >
            <option value="">None: only I see these notes and specimens</option>
            {outings
              .sort((a, b) => b.date.localeCompare(a.date))
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}, {new Date(o.date).toLocaleDateString()}
                </option>
              ))}
          </select>
        </label>
      )}

      <fieldset disabled={!mine} className="contents">
      <Section title="Event">
        <div className="grid grid-cols-2 gap-3">
          <Field event={event} k="fieldNumber" label="fieldNumber" hint="Field number" />
          <label className="flex flex-col gap-1">
            <span>
              Start <span className="text-xs text-slate-600">(eventDate)</span>
            </span>
            <input
              type="datetime-local"
              value={localInput(event.eventDate)}
              onChange={(e) =>
                e.target.value && void updateEvent(event.id, { eventDate: new Date(e.target.value).toISOString() }).then(kick)
              }
              className="rounded bg-white ring-1 ring-inset ring-slate-300 px-2 py-2"
            />
          </label>
        </div>
        <Field event={event} k="recordedBy" label="recordedBy" hint="Collectors" placeholder="Names, separated by |" />
        <Field event={event} k="samplingProtocol" label="samplingProtocol" hint="Method" placeholder="e.g. seine, backpack electrofishing" />
        <Field event={event} k="samplingEffort" label="samplingEffort" hint="Effort" placeholder="e.g. 6 seine hauls; 1,200 s shocking" />
        <Field event={event} k="habitat" label="habitat" hint="Habitat" placeholder="e.g. riffle-run, gravel substrate" />
        <Field event={event} k="eventRemarks" label="eventRemarks" hint="Remarks" multiline />
      </Section>

      <Section title="Location">
        <Field event={event} k="locality" label="locality" hint="Locality" placeholder="e.g. Tibbee Creek at Hwy 50 bridge" />
        <div className="grid grid-cols-2 gap-3">
          <Field event={event} k="waterBody" label="waterBody" hint="Water body" />
          <Field event={event} k="county" label="county" hint="County" />
          <Field event={event} k="stateProvince" label="stateProvince" hint="State" />
          <Field event={event} k="countryCode" label="countryCode" hint="Country code" placeholder="US" />
        </div>
        {event.decimalLatitude != null && event.decimalLongitude != null ? (
          <>
            <LocationPicker
              value={{ lat: event.decimalLatitude, lng: event.decimalLongitude }}
              accuracyM={event.coordinateUncertaintyInMeters}
              readOnly={!mine}
              onChange={(p) =>
                void updateEvent(event.id, { decimalLatitude: p.lat, decimalLongitude: p.lng }).then(kick)
              }
              className="h-56 overflow-hidden rounded-lg"
            />
            <p className="font-mono text-xs text-slate-600">
              {event.decimalLatitude.toFixed(6)}, {event.decimalLongitude.toFixed(6)}
              {event.coordinateUncertaintyInMeters != null && ` ±${Math.round(event.coordinateUncertaintyInMeters)} m`}
              {mine && ' · drag the pin to adjust'}
            </p>
          </>
        ) : (
          <p className="text-slate-600">{!mine ? 'No position recorded.' : geo.error ? `GPS unavailable (${geo.error})` : 'Getting GPS fix…'}</p>
        )}
      </Section>

      <Section title="Field notes">
        {mine && (
          <p className="text-slate-600">
            Photograph the completed field sheet; the photos are linked as <i>fieldNotes</i>.
          </p>
        )}
        {!mine && photos.length === 0 && <p className="text-slate-600">No field sheet photos.</p>}
        <div className="grid grid-cols-2 gap-2">
          {photos.map((p) => (
            <SheetPhoto key={p.id} photo={p} />
          ))}
        </div>
        {mine && <label className="self-start rounded bg-slate-200 px-3 py-2 font-semibold">
          Photograph field sheet
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void addSheetPhoto(e.target.files?.[0])} />
        </label>}
      </Section>
      </fieldset>

      <Section title={`Specimens (${specimens?.length ?? 0})`}>
        {specimens?.length === 0 && <p className="text-slate-600">None yet.{mine && ' Scan vial tags while this event is active.'}</p>}
        <ul className="flex flex-col">
          {specimens?.map((v) => (
            <li key={v.tagId} className="border-t border-slate-200 py-2 first:border-0">
              <Link to={`/specimen/${v.tagId}`} className="flex justify-between gap-2">
                <span className="font-mono">{formatTagId(v.tagId)}</span>
                <span className="truncate italic text-slate-700">
                  {v.species || <span className="not-italic text-slate-500">no species</span>}
                  {v.individualCount > 1 && <span className="not-italic text-slate-600"> × {v.individualCount}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  )
}
