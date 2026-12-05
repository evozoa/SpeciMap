import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { db } from '../db/schema'
import { getActiveEvent } from '../events/store'
import { byDay, eventEntries, type EventEntry } from '../outings/list'
import { clearActiveOuting, getActiveOuting, outingTitle } from '../outings/store'
import { formatTagId } from '../lib/tagid'
import { syncAll } from '../sync/triggers'
import Logo from '../components/Logo'
import { currentPlans, describeDates } from '../plans/store'
import MiniMap from '../map/MiniMap'

/** The start page: the user's events and those they take part in, by date. */
export default function Home() {
  const { session } = useAuth()
  const userId = session?.user.id
  const entries = useLiveQuery(
    async () =>
      eventEntries(
        await db.events.toArray(),
        await db.outings.toArray(),
        await db.outingPeople.toArray(),
        await db.records.toArray(),
        userId,
        await db.plans.toArray(),
      ),
    [userId],
  )
  const plans = useLiveQuery(async () => currentPlans(await db.plans.toArray()), [], [])
  const outing = useLiveQuery(async () => {
    const o = await getActiveOuting()
    return o ? { id: o.id, title: outingTitle(await db.events.get(o.id), o) } : null
  }, [], null)
  const pending = useLiveQuery(
    () => db.records.where('status').anyOf('queued', 'error').count(),
    [],
    0,
  )
  const [syncing, setSyncing] = useState(false)
  const activeEvent = useLiveQuery(() => getActiveEvent(), [], null)
  const incoming = useLiveQuery(async () => ((await db.meta.get('incomingTransfers'))?.value as number | undefined) ?? 0, [], 0)

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4">
      <header className="flex flex-col gap-3">
        <h1>
          <Logo />
        </h1>
        <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <Link to="/specimens" className="text-teal-700 underline">
            Specimens
          </Link>
          <Link to="/tags" className="text-teal-700 underline">
            Tag sheets
          </Link>
 <Link to="/templates" className="text-teal-700 underline">
            Field note templates
          </Link>
          <Link to="/export" className="text-teal-700 underline">
            Export
          </Link>
          <Link to="/transfers" className="text-teal-700 underline">
            Transfers
          </Link>
          <Link to="/collections" className="text-teal-700 underline">
            Collections
          </Link>
          <Link to="/settings" className="text-slate-600 underline">
            Settings
          </Link>
        </nav>
      </header>

      {incoming > 0 && (
        <Link to="/transfers" className="rounded-lg bg-sky-100 p-4 text-sm text-sky-900">
          <span className="font-semibold">
            {incoming} transfer{incoming > 1 ? 's' : ''} waiting for you to accept.
          </span>{' '}
          Open to review.
        </Link>
      )}

      {!session && (
        <Link
          to="/auth"
          className="rounded-lg bg-teal-700 text-white px-4 py-3 text-center font-semibold"
        >
          Sign in to start recording
        </Link>
      )}

      {session && (
        <Link to="/outing/new" className="rounded-lg bg-teal-700 text-white px-4 py-3 text-center font-semibold">
          Start or join a shared event
        </Link>
      )}
      {session && (
        <Link to="/plan/new" className="rounded-lg bg-white ring-1 ring-inset ring-slate-300 px-4 py-3 text-center font-semibold">
          Plan an event in advance
        </Link>
      )}

      {outing ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-teal-100 p-4 text-sm text-teal-900">
          <Link to={`/event/${outing.id}`}>
            <span className="font-semibold">You are on {outing.title}.</span> Specimens you scan now are
            shared with the team.
          </Link>
          <button onClick={() => void clearActiveOuting()} className="shrink-0 rounded bg-white ring-1 ring-inset ring-teal-300 px-3 py-1.5 font-semibold">
            Pause
          </button>
        </div>
      ) : activeEvent ? (
        <Link to={`/event/${activeEvent.id}`} className="rounded-lg bg-teal-100 p-4 text-sm text-teal-900">
          <span className="font-semibold">
            Event {activeEvent.fieldNumber || (activeEvent.tagId ? formatTagId(activeEvent.tagId) : '')} is active.
          </span>{' '}
          Specimens you scan now join it. Open to edit or end it.
        </Link>
      ) : (
        <p className="text-sm text-slate-600">
          Collecting alone? Scan a field sheet to start an event. Then scan vial tags with your phone's camera app to
          record specimens.
        </p>
      )}

      {pending > 0 && (
        <div className="flex items-center justify-between rounded-lg bg-amber-100 px-4 py-3">
          <span className="text-sm text-amber-900">
            {pending} record{pending > 1 ? 's' : ''} waiting to upload
          </span>
          <button
            disabled={syncing || !navigator.onLine}
            onClick={() => {
              setSyncing(true)
              void syncAll().finally(() => setSyncing(false))
            }}
            className="rounded bg-amber-700 text-white px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      )}

      {plans.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-slate-600">Planned</h2>
          {plans.map((p) => (
            <Link key={p.id} to={`/plan/${p.id}`} className="flex gap-3 rounded-lg bg-sky-50 p-3">
              <MiniMap position={{ lat: p.decimalLatitude, lng: p.decimalLongitude }} footprint={p.footprint} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="font-semibold">{p.title}</div>
                <div className="text-sm text-slate-700">{describeDates(p)}</div>
                <div className="text-xs text-slate-600">Scan a tag there to start.</div>
              </div>
            </Link>
          ))}
        </section>
      )}

      {entries?.length === 0 && <p className="text-sm text-slate-600">No events yet.</p>}
      {byDay(entries ?? []).map(({ day, entries: list }) => (
        <section key={day} className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-slate-600">{day}</h2>
          {list.map((e) => (
            <EventCard key={e.id} e={e} active={e.id === (outing?.id ?? activeEvent?.id)} />
          ))}
        </section>
      ))}
      {(plans.length > 0 || entries?.some((e) => e.position)) && (
        <p className="text-center text-xs text-slate-500">
          Maps ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">
            OpenStreetMap
          </a>{' '}
          contributors
        </p>
      )}
    </div>
  )
}

const pill = 'rounded-full px-2 py-0.5 text-xs font-semibold'

function EventCard({ e, active }: { e: EventEntry; active: boolean }) {
  const names = e.participants.length > 4 ? [...e.participants.slice(0, 3), `${e.participants.length - 3} more`] : e.participants
  return (
    <Link to={`/event/${e.id}`} className={`flex gap-3 rounded-lg p-3 ${active ? 'bg-teal-50 ring-2 ring-inset ring-teal-600' : 'bg-sky-50'}`}>
      <MiniMap position={e.position} footprint={e.footprint} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="font-semibold">{e.title}</div>
        <div className="text-sm text-slate-700">{names.join(', ')}</div>
        <div className="text-xs text-slate-600">
          {new Date(e.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} · {e.specimens} specimen
          {e.specimens === 1 ? '' : 's'}
          {e.note && ` · ${e.note}`}
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {active && <span className={`${pill} bg-teal-700 text-white`}>Active</span>}
          {e.shared && <span className={`${pill} bg-slate-200`}>{e.mine ? 'Shared, yours' : 'Shared'}</span>}
          {e.requests > 0 && (
            <span className={`${pill} bg-amber-700 text-white`}>
              {e.requests} asking to join
            </span>
          )}
          {e.status === 'error' && <span className={`${pill} bg-red-700 text-white`}>Needs attention</span>}
          {e.status !== 'error' && e.status !== 'synced' && <span className={`${pill} bg-amber-700 text-white`}>Not uploaded</span>}
        </div>
      </div>
    </Link>
  )
}
