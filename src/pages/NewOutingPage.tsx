import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { useGeoWatch } from '../capture/useGeoWatch'
import JoinPrompts, { inHours, type Prompting } from '../outings/JoinPrompts'
import { nearbyOutings, type NearbyOuting } from '../outings/api'
import { createOuting, DEFAULT_RADIUS_M, startJoining } from '../outings/store'
import PlanPrompt from '../plans/PlanPrompt'
import { syncAll } from '../sync/triggers'

const within = (m: number) => (m < 1000 ? `within ${m} m` : `within ${m / 1000} km`)
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/**
 * /outing/new: join a shared event near here, or start one. Starting one next
 * to another takes two warnings, since two events split the team's records.
 */
export default function NewOutingPage() {
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const geo = useGeoWatch(true)
  const [near, setNear] = useState<NearbyOuting[] | 'checking' | 'failed'>('checking')
  const [attempt, setAttempt] = useState(0)
  const [step, setStep] = useState<'nearby' | 'form' | 'sure'>('nearby')
  const [title, setTitle] = useState('')
  const [prompts, setPrompts] = useState<Prompting>(() => ({ nearby: true, radiusM: DEFAULT_RADIUS_M, until: inHours(12) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const here = geo.fix
  // Look once there is a position, and again if it turns out to be well off.
  const spot = here ? `${here.lat.toFixed(2)},${here.lng.toFixed(2)}` : null
  useEffect(() => {
    if (!session) return
    if (!here) {
      if (geo.error) setNear('failed')
      return
    }
    let live = true
    setNear((n) => (Array.isArray(n) ? n : 'checking'))
    // A weak signal counts as none: never keep someone in the field waiting.
    const slow = setTimeout(() => live && setNear((n) => (n === 'checking' ? 'failed' : n)), 10_000)
    nearbyOutings(here.lat, here.lng)
      .then((list) => live && setNear(list))
      .catch(() => live && setNear('failed'))
      .finally(() => clearTimeout(slow))
    return () => {
      live = false
      clearTimeout(slow)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, spot, geo.error, attempt])

  if (!loading && !session) {
    stashResumePath('/outing/new')
    return <Navigate to="/auth" replace />
  }
  const found = Array.isArray(near) ? near : []

  async function join(o: NearbyOuting) {
    setBusy(true)
    if (!o.joined) await startJoining({ id: o.event_id, code: null, title: o.title || `${o.owner}'s event` })
    void syncAll()
    navigate(`/event/${o.event_id}`, { replace: true })
  }

  async function create() {
    if (!session || busy) return
    if (found.length && step !== 'sure') return setStep('sure')
    if (prompts.nearby && Date.parse(prompts.until) <= Date.now()) return setError('Choose an end time in the future.')
    setBusy(true)
    setError(null)
    try {
      const id = await createOuting({
        userId: session.user.id,
        title,
        fix: here,
        nearby: prompts.nearby,
        radiusM: prompts.radiusM,
        joinUntil: new Date(prompts.until).toISOString(),
      })
      if (navigator.onLine) void syncAll()
      navigate(`/event/${id}`, { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  const list = (
    <ul className="flex flex-col gap-2">
      {found.map((o) => (
        <li key={o.event_id} className="flex items-center justify-between gap-3 rounded-lg bg-white p-3 ring-1 ring-inset ring-amber-300">
          <span className="min-w-0">
            <span className="block font-semibold">{o.title || `${o.owner}'s event`}</span>
            <span className="block text-xs text-slate-600">
              {o.owner} · {people(o.people)} · {within(o.within_m)} · started{' '}
              {new Date(o.started).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            </span>
          </span>
          <button disabled={busy} onClick={() => void join(o)} className="shrink-0 rounded bg-teal-700 px-3 py-2 font-semibold text-white disabled:opacity-50">
            {o.joined ? 'Open' : 'Ask to join'}
          </button>
        </li>
      ))}
    </ul>
  )

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4 text-sm">
      <header className="flex items-center justify-between">
        <Link to="/" className="text-slate-600 underline">
          ← Events
        </Link>
        <h1 className="text-xl font-bold">Shared event</h1>
      </header>

      <PlanPrompt onJoined={(id) => navigate(`/event/${id}`, { replace: true })} plansOnly />

      {step === 'nearby' && (
        <>
          <section className="flex flex-col gap-1 rounded-lg bg-sky-50 p-4">
            <h2 className="font-semibold">Is your team already on SpeciMap?</h2>
            <p className="text-slate-700">
              Scan the QR code on a teammate's shared event with your phone's camera app. No one has to approve it.
              Without signal you can still start collecting; you join when you are back online.
            </p>
          </section>
          {near === 'checking' && <p className="text-slate-600">{here ? 'Looking for shared events near you…' : 'Getting your position…'}</p>}
          {near === 'failed' && (
            <section className="flex flex-col gap-2 rounded-lg bg-amber-50 p-4 text-amber-900 ring-1 ring-inset ring-amber-300">
              <p>
                <b>Can't check for shared events near you</b> ({here ? 'no signal' : 'no GPS position'}). Ask your team
                whether someone has already started one.
              </p>
              <button
                onClick={() => {
                  setNear('checking')
                  setAttempt(attempt + 1)
                }}
                className="self-start underline"
              >
                Try again
              </button>
            </section>
          )}
          {Array.isArray(near) && !found.length && <p className="text-slate-600">No shared events near you.</p>}
          {found.length > 0 && (
            <section className="flex flex-col gap-3 rounded-lg bg-amber-50 p-4 ring-1 ring-inset ring-amber-300">
              <p className="text-amber-900">
                <b>{found.length === 1 ? 'There is already a shared event here.' : 'There are already shared events here.'}</b> If
                you are with this team, join it: everyone then sees the same list of specimens.
              </p>
              {list}
            </section>
          )}
          <button
            disabled={near === 'checking'}
            onClick={() => setStep('form')}
            className={`rounded-lg px-4 py-3 text-base font-semibold disabled:opacity-50 ${
              found.length ? 'bg-white ring-1 ring-inset ring-slate-300' : 'bg-teal-700 text-white'
            }`}
          >
            {found.length ? 'None of these is my team' : 'Start a new shared event'}
          </button>
        </>
      )}

      {step === 'form' && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
            <label className="flex flex-col gap-1">
              <span>
                Place or name <span className="text-xs text-slate-600">(locality)</span>
              </span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                placeholder="e.g. Tibbee Creek at Hwy 50 bridge"
                className="rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500"
              />
            </label>
            <p className="text-xs text-slate-600">
              {here ? `Centred on your position (±${Math.round(here.accuracyM)} m).` : 'No GPS position yet. It is filled in when there is one.'}
            </p>
          </section>
          <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
            <h2 className="font-semibold">Who should be prompted to join?</h2>
            <JoinPrompts value={prompts} onChange={setPrompts} />
          </section>
          {error && <p className="text-red-700">{error}</p>}
          <button disabled={busy || !title.trim()} className="rounded-lg bg-teal-700 px-4 py-3 text-base font-semibold text-white disabled:opacity-50">
            Start shared event
          </button>
        </form>
      )}

      {step === 'sure' && (
        <section className="flex flex-col gap-3 rounded-lg bg-amber-50 p-4 ring-1 ring-inset ring-amber-300">
          <h2 className="text-lg font-semibold text-amber-900">Start a second event here?</h2>
          <p className="text-amber-900">
            People on different events can't see each other's specimens, so the same species may be collected twice.
            Start another only if you are a separate team.
          </p>
          {list}
          {error && <p className="text-red-700">{error}</p>}
          <button disabled={busy} onClick={() => void create()} className="rounded-lg bg-white px-4 py-3 font-semibold ring-1 ring-inset ring-slate-300 disabled:opacity-50">
            We are a separate team: start "{title.trim()}"
          </button>
        </section>
      )}
    </div>
  )
}
