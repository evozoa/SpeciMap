/**
 * Shown while scanning: "You are in the Highway 50 roadkill survey. Record for
 * it?" Asked once per visit. Plans are matched on the phone, so this works
 * offline; shared events the user wasn't invited to are looked up online.
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { useGeoWatch } from '../capture/useGeoWatch'
import { db } from '../db/schema'
import { nearbyOutings, type NearbyOuting } from '../outings/api'
import { answeredPrompts, getActiveOuting, rememberAnswer, setActiveOuting, startJoining } from '../outings/store'
import { syncAll } from '../sync/triggers'
import { describeDates, matchPlans, startVisit, type PlanMatch } from './store'

export default function PlanPrompt({ onJoined, plansOnly = false }: { onJoined?: (outingId: string) => void; plansOnly?: boolean }) {
  const userId = useAuth().session?.user.id
  const state = useLiveQuery(async () => ({
    active: !!(await getActiveOuting()),
    answered: await answeredPrompts(),
    plans: await db.plans.toArray(),
    events: await db.events.filter((e) => !!e.isOuting).toArray(),
    outings: await db.outings.toArray(),
  }), [])
  const open = !!state && !state.active && !!userId
  const { fix } = useGeoWatch(open)
  const [near, setNear] = useState<NearbyOuting[]>([])
  const [busy, setBusy] = useState(false)

  const spot = fix ? `${fix.lat.toFixed(3)},${fix.lng.toFixed(3)}` : null
  useEffect(() => {
    if (!open || plansOnly || !fix || !navigator.onLine) return
    let live = true
    nearbyOutings(fix.lat, fix.lng).then((l) => live && setNear(l), () => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, plansOnly, spot])

  if (!open || !fix) return null
  const matches = matchPlans(state.plans, state.events, state.answered, fix)
  const planned = new Set(matches.map((m) => m.id))
  const others = plansOnly ? [] : near.filter((o) => !planned.has(o.event_id) && !state.answered.includes(o.event_id))
  if (!matches.length && !others.length) return null

  async function done(id: string) {
    if (navigator.onLine) void syncAll()
    onJoined?.(id)
  }
  async function record(m: PlanMatch) {
    setBusy(true)
    await done(await startVisit(m.plan, m.day))
  }
  async function join(o: NearbyOuting) {
    setBusy(true)
    if (o.joined && state?.outings.some((x) => x.id === o.event_id)) await setActiveOuting(o.event_id)
    else await startJoining({ id: o.event_id, code: null, title: o.title || `${o.owner}'s event` })
    await done(o.event_id)
  }
  async function no() {
    setBusy(true)
    for (const id of [...matches.map((m) => m.id), ...others.map((o) => o.event_id)]) await rememberAnswer(id)
    setBusy(false)
  }

  const started = (id: string) => state.events.some((e) => e.id === id)
  const only = matches.length + others.length === 1
  const button = 'rounded-lg px-4 py-3 text-base font-semibold disabled:opacity-50'
  return (
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-slate-900/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Event here">
      <div className="flex max-h-full w-full max-w-md flex-col gap-4 overflow-auto rounded-xl bg-white p-5 text-sm shadow-xl">
        <h2 className="text-lg font-bold">{only ? 'Record for this event?' : 'Which event is this for?'}</h2>
        {matches.map((m) => (
          <div key={m.id} className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4">
            <span className="text-base font-semibold">{m.plan.title}</span>
            <span className="text-slate-600">
              Planned for here, {describeDates(m.plan)}. {started(m.id) && 'Your team has started.'}
            </span>
            <button disabled={busy} onClick={() => void record(m)} className={`${button} bg-teal-700 text-white`}>
              {started(m.id) ? 'Yes, join my team' : 'Yes, start it'}
            </button>
          </div>
        ))}
        {others.map((o) => (
          <div key={o.event_id} className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4">
            <span className="text-base font-semibold">{o.title || `${o.owner}'s event`}</span>
            <span className="text-slate-600">
              {o.owner} is running this shared event here.{!o.joined && ' If you are with them, ask to join.'}
            </span>
            <button disabled={busy} onClick={() => void join(o)} className={`${button} bg-teal-700 text-white`}>
              {o.joined ? 'Yes, record for it' : 'Ask to join'}
            </button>
          </div>
        ))}
        <button disabled={busy} onClick={() => void no()} className={`${button} bg-white ring-1 ring-inset ring-slate-300`}>
          {only ? 'No, not for this' : 'None of these'}
        </button>
      </div>
    </div>
  )
}
