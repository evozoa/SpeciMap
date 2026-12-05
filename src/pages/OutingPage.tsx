import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import QRCode from 'qrcode'
import { useAuth } from '../auth/AuthProvider'
import { useGeoWatch } from '../capture/useGeoWatch'
import { db, type LocalOuting } from '../db/schema'
import { endEvent, setEventLocationIfMissing, updateEvent } from '../events/store'
import { localInput } from '../lib/localInput'
import { formatTagId } from '../lib/tagid'
import LocationPicker from '../map/LocationPicker'
import ShapeMap from '../plans/ShapeMap'
import JoinPrompts, { type Prompting } from '../outings/JoinPrompts'
import { answerRequest, leaveOuting, removePerson, saveSettings } from '../outings/api'
import { getPrefs } from '../lib/prefs'
import TeamSummary from '../outings/TeamSummary'
import { clearActiveOuting, eventForCapture, getActiveOuting, joinLink, outingTitle, setActiveOuting } from '../outings/store'
import { useTeam } from '../outings/useTeam'
import { syncAll } from '../sync/triggers'
import { Field, kick, Section } from './EventPage'

function JoinQr({ outing }: { outing: LocalOuting }) {
  const [src, setSrc] = useState<string | null>(null)
  const link = joinLink(outing)
  useEffect(() => {
    void QRCode.toDataURL(link, { margin: 2, width: 560, errorCorrectionLevel: 'M' }).then(setSrc)
  }, [link])
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      {src && <img src={src} alt="QR code to join this event" className="w-64 rounded-lg ring-1 ring-slate-300" />}
      <p className="text-slate-600">
        Teammates scan this with their phone's camera app. Anyone with this code can join and see exact localities.
      </p>
      {'share' in navigator && (
        <button onClick={() => void navigator.share({ title: 'Join my SpeciMap event', url: link }).catch(() => {})} className="text-teal-700 underline">
          Send the link instead
        </button>
      )}
    </div>
  )
}

function Settings({ outing }: { outing: LocalOuting }) {
  const [value, setValue] = useState<Prompting>({
    nearby: outing.nearby,
    radiusM: outing.radiusM,
    until: localInput(outing.joinUntil ?? new Date().toISOString()),
  })
  const [note, setNote] = useState<string | null>(null)
  return (
    <>
      <JoinPrompts
        value={value}
        onChange={(v) => {
          setValue(v)
          setNote(null)
        }}
      />
      <button
        onClick={() =>
          void saveSettings(outing.id, { nearby: value.nearby, radiusM: value.radiusM, joinUntil: new Date(value.until).toISOString() }).then(
            () => setNote('Saved.'),
            (e: unknown) => setNote(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : 'This needs signal. Try again when online.'),
          )
        }
        className="self-start rounded bg-slate-200 px-3 py-2 font-semibold"
      >
        Save
      </button>
      {note && <p className="text-slate-700">{note}</p>}
    </>
  )
}

/** A shared event: its team, everyone's field notes, and the team's specimens. */
export default function OutingPage({ id }: { id: string }) {
  const userId = useAuth().session?.user.id
  const navigate = useNavigate()
  const event = useLiveQuery(async () => (await db.events.get(id)) ?? null, [id])
  const outing = useLiveQuery(async () => (await db.outings.get(id)) ?? null, [id])
  const active = useLiveQuery(async () => (await getActiveOuting())?.id === id, [id], false)
  const planId = event?.planId ?? outing?.planId
  const plan = useLiveQuery(async () => (planId ? await db.plans.get(planId) : undefined), [planId])
  const team = useTeam(id, userId)
  const mine = !!event && event.createdBy === userId
  const geo = useGeoWatch(mine && event.decimalLatitude == null)
  const [qr, setQr] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (mine && geo.fix) void setEventLocationIfMissing(id, geo.fix).then(kick)
  }, [id, mine, geo.fix])

  if (event === undefined || outing === undefined || !team) return null
  const on = outing?.status === 'owner' || outing?.status === 'member'
  const waiting = outing?.status === 'joining' || outing?.status === 'asking' || outing?.status === 'starting'

  /** Team changes happen on the server; then fetch the result. */
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setConfirming(null)
    try {
      await work()
      await syncAll()
    } catch (e) {
      setError(!navigator.onLine ? 'This needs signal. Try again when online.' : e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function openMine() {
    if (!userId) return
    const [{ recordedBy }, { fieldNumberPrefix }] = await Promise.all([getPrefs('exportPrefs'), getPrefs('collectorPrefs')])
    const mineId = await eventForCapture({ userId, recordedBy, fieldNumberPrefix }, null)
    if (mineId) navigate(`/event/${mineId}`)
  }

  const requests = team.people.filter((p) => p.status === 'requested')
  const members = team.people.filter((p) => p.status !== 'requested').sort((a, b) => Number(b.status === 'owner') - Number(a.status === 'owner'))
  const small = 'shrink-0 rounded px-3 py-1.5 font-semibold disabled:opacity-50'

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4 text-sm">
      <header className="flex flex-col gap-1">
        <Link to="/" className="text-slate-600 underline">
          ← Events
        </Link>
        <h1 className="text-xl font-bold">{outingTitle(event, outing)}</h1>
        <p className="text-slate-600">
          {new Date(event?.eventDate ?? outing?.at ?? Date.now()).toLocaleString()}
          {event?.eventEnd && ` to ${new Date(event.eventEnd).toLocaleString()}`}
        </p>
        {plan && (
          <Link to={`/plan/${plan.id}`} className="text-teal-700 underline">
            Planned event and other visits
          </Link>
        )}
      </header>

      {event?.status === 'error' && <p className="rounded-lg bg-red-100 p-3 text-red-800">Upload failed: {event.lastError}</p>}
      {outing?.status === 'failed' && (
        <p className="rounded-lg bg-amber-100 p-4 text-amber-900">
          {outing.error} Anything you recorded is kept as your own event.
        </p>
      )}
      {waiting && (
        <p className="rounded-lg bg-amber-100 p-4 text-amber-900">
          {outing.status === 'starting'
            ? 'Started on this phone. Start collecting: your specimens are shared with the team when you have signal.'
            : outing.status === 'joining'
            ? 'You join as soon as your phone and the owner\'s have both been online. Start collecting: your specimens are added to the team then.'
            : 'The owner has been asked to let you in. Start collecting: your specimens are shared with the team once they say yes. To join at once, scan the QR code on a teammate\'s phone.'}
        </p>
      )}

      {outing && outing.status !== 'failed' && !event?.eventEnd && (
        <div className={`flex items-center justify-between gap-3 rounded-lg p-4 ${active ? 'bg-teal-100' : 'bg-sky-50'}`}>
          <span>{active ? 'Active: specimens you capture now are shared with the team.' : 'Not active on this phone.'}</span>
          {active ? (
            <button onClick={() => void clearActiveOuting()} className={`${small} bg-white ring-1 ring-inset ring-teal-300`}>
              Pause
            </button>
          ) : (
            <button onClick={() => void setActiveOuting(id)} className={`${small} bg-teal-700 text-white`}>
              Make active
            </button>
          )}
        </div>
      )}

      {on && outing.code && !event?.eventEnd && (
        <Section title="Add teammates">
          {qr ? (
            <JoinQr outing={outing} />
          ) : (
            <button onClick={() => setQr(true)} className="rounded-lg bg-teal-700 px-4 py-3 font-semibold text-white">
              Show the QR code to join
            </button>
          )}
        </Section>
      )}

      <Section title={`Participants (${Math.max(members.length, 1)})`}>
        {error && <p className="text-red-700">{error}</p>}
        {requests.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-amber-100 p-3 text-amber-900">
            <span>
              <b>{p.name}</b> asks to join
            </span>
            <span className="flex gap-2">
              <button disabled={busy} onClick={() => void act(() => answerRequest(id, p.userId, false))} className={`${small} bg-white ring-1 ring-inset ring-amber-300`}>
                No
              </button>
              <button disabled={busy} onClick={() => void act(() => answerRequest(id, p.userId, true))} className={`${small} bg-teal-700 text-white`}>
                Let in
              </button>
            </span>
          </div>
        ))}
        <ul>
          {members.length === 0 && <li className="py-1">You</li>}
          {members.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 border-t border-slate-200 py-2 first:border-0">
              <span>
                {team.nameOf(p.userId)}
                {p.status === 'owner' && <span className="text-slate-600"> · owner</span>}
              </span>
              {mine && p.status === 'member' && (
                <button onClick={() => setConfirming(p.userId)} className="text-slate-600 underline">
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {confirming && confirming !== 'leave' && (
          <div className="flex flex-col gap-2 rounded bg-amber-100 p-3 text-amber-900">
            <p>
              Remove {team.nameOf(confirming)}? They stop seeing the team's specimens, the team stops seeing theirs, and
              the QR code changes.
            </p>
            <span className="flex gap-2">
              <button onClick={() => setConfirming(null)} className={`${small} bg-white ring-1 ring-inset ring-amber-300`}>
                Cancel
              </button>
              <button disabled={busy} onClick={() => void act(() => removePerson(id, confirming))} className={`${small} bg-red-700 text-white`}>
                Remove
              </button>
            </span>
          </div>
        )}
      </Section>

      <Section title={`Team specimens (${team.specimens.length})`}>
        <p className="text-xs text-slate-600">
          {team.updated ? `Updated ${new Date(team.updated).toLocaleString()}.` : 'Not updated yet.'} Teammates' specimens
          appear once both phones have had signal.
        </p>
        {team.specimens.length === 0 && <p className="text-slate-600">None yet. Scan vial tags to record specimens.</p>}
        <ul>
          {team.species.map((s) => (
            <li key={s.name} className="border-t border-slate-200 first:border-0">
              <details>
                <summary className="cursor-pointer py-2">
                  {s.name ? <i>{s.name}</i> : <span className="text-slate-600">No species yet</span>} × {s.individuals}
                  <span className="text-slate-600"> · {s.collectors.join(', ')}</span>
                </summary>
                <ul className="pb-2 pl-4">
                  {s.specimens.map((v) => (
                    <li key={v.tagId} className="py-1">
                      <Link to={`/specimen/${v.tagId}`} className="font-mono text-teal-700 underline">
                        {formatTagId(v.tagId)}
                      </Link>{' '}
                      <span className="text-slate-600">{team.nameOf(v.first.collectorId)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
          {team.specimens.some((v) => v.kind === 'edna_filter') && (
            <li className="border-t border-slate-200 first:border-0">
              <details>
                <summary className="cursor-pointer py-2">eDNA filters × {team.specimens.filter((v) => v.kind === 'edna_filter').length}</summary>
                <ul className="pb-2 pl-4">
                  {team.specimens
                    .filter((v) => v.kind === 'edna_filter')
                    .map((v) => (
                      <li key={v.tagId} className="py-1">
                        <Link to={`/specimen/${v.tagId}`} className="font-mono text-teal-700 underline">
                          {formatTagId(v.tagId)}
                        </Link>{' '}
                        <span className="text-slate-600">{team.nameOf(v.first.collectorId)}</span>
                      </li>
                    ))}
                </ul>
              </details>
            </li>
          )}
        </ul>
      </Section>

      <TeamSummary event={event} notes={team.notes} captures={team.captures} nameOf={team.nameOf} />

      <Section title={`Field notes (${team.notes.length})`}>
        <p className="text-slate-600">
          Each person keeps their own. Scan a field sheet to start yours; otherwise they start with your first specimen.
        </p>
        {active && (
          <button onClick={() => void openMine()} className="self-start rounded bg-teal-700 px-3 py-2 font-semibold text-white">
            Fill in my field notes
          </button>
        )}
        <ul>
          {team.notes.map((e) => (
            <li key={e.id} className="border-t border-slate-200 py-2 first:border-0">
              <Link to={`/event/${e.id}`} className="flex justify-between gap-2">
                <span className="text-teal-700 underline">{team.nameOf(e.createdBy)}</span>
                <span className="truncate text-slate-600">{[e.fieldNumber, e.samplingProtocol].filter(Boolean).join(' · ')}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      {event && (
        <fieldset disabled={!mine} className="contents">
          <Section title="Place and method">
            <p className="text-xs text-slate-600">
              {mine ? 'Used for everyone whose own notes leave these blank.' : 'Set by the owner, and used where your own notes leave these blank.'}
            </p>
            <Field event={event} k="locality" label="locality" hint="Locality" />
            <div className="grid grid-cols-2 gap-3">
              <Field event={event} k="waterBody" label="waterBody" hint="Water body" />
              <Field event={event} k="county" label="county" hint="County" />
              <Field event={event} k="stateProvince" label="stateProvince" hint="State" />
              <Field event={event} k="countryCode" label="countryCode" hint="Country code" placeholder="US" />
            </div>
            <Field event={event} k="habitat" label="habitat" hint="Habitat" />
            <Field event={event} k="samplingProtocol" label="samplingProtocol" hint="Method" />
            <Field event={event} k="eventRemarks" label="eventRemarks" hint="Remarks" multiline />
            {event.footprint ? (
              <ShapeMap footprint={event.footprint} className="h-56 overflow-hidden rounded-lg" />
            ) : event.decimalLatitude != null && event.decimalLongitude != null && (
              <LocationPicker
                value={{ lat: event.decimalLatitude, lng: event.decimalLongitude }}
                accuracyM={event.coordinateUncertaintyInMeters}
                readOnly={!mine}
                onChange={(p) => void updateEvent(id, { decimalLatitude: p.lat, decimalLongitude: p.lng }).then(kick)}
                className="h-56 overflow-hidden rounded-lg"
              />
            )}
          </Section>
        </fieldset>
      )}

      {mine && outing?.status === 'owner' && !event.eventEnd && (
        <Section title="Who is prompted to join">
          <Settings key={`${outing.nearby}${outing.radiusM}${outing.joinUntil}`} outing={outing} />
        </Section>
      )}

      {mine && !event.eventEnd && (
        <button onClick={() => void endEvent(id).then(kick)} className="rounded-lg bg-slate-200 px-4 py-3 font-semibold">
          End the event for everyone
        </button>
      )}
      {mine && event.eventEnd && (
        <button onClick={() => void updateEvent(id, { eventEnd: null }).then(() => setActiveOuting(id)).then(kick)} className="rounded-lg bg-slate-200 px-4 py-3 font-semibold">
          Reopen the event
        </button>
      )}
      {outing?.status === 'member' &&
        (confirming === 'leave' ? (
          <div className="flex flex-col gap-2 rounded-lg bg-amber-100 p-4 text-amber-900">
            <p>Leave? Your specimens here stop being shared with the team, and you stop seeing theirs.</p>
            <span className="flex gap-2">
              <button onClick={() => setConfirming(null)} className={`${small} bg-white ring-1 ring-inset ring-amber-300`}>
                Cancel
              </button>
              <button disabled={busy} onClick={() => void act(() => leaveOuting(id))} className={`${small} bg-red-700 text-white`}>
                Leave
              </button>
            </span>
          </div>
        ) : (
          <button onClick={() => setConfirming('leave')} className="text-slate-600 underline">
            Leave this event
          </button>
        ))}
    </div>
  )
}
