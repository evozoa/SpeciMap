import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import QRCode from 'qrcode'
import { useAuth } from '../auth/AuthProvider'
import { db } from '../db/schema'
import { deletePlan, planPeople, removeFromPlan, type PlanPerson } from '../plans/api'
import { describeShape } from '../plans/geo'
import ShapeMap from '../plans/ShapeMap'
import { describeDates, localDate, planLink, startVisit, visitDay, visitId } from '../plans/store'
import { syncAll } from '../sync/triggers'
import { Section } from './EventPage'

/** /plan/:id: a planned event, its team and its visits. */
export default function PlanPage() {
  const { id } = useParams<{ id: string }>()
  const userId = useAuth().session?.user.id
  const navigate = useNavigate()
  const plan = useLiveQuery(async () => (id ? ((await db.plans.get(id)) ?? null) : null), [id])
  const visits = useLiveQuery(async () => (await db.events.filter((e) => e.planId === id).toArray()).sort((a, b) => b.eventDate.localeCompare(a.eventDate)), [id], [])
  const [people, setPeople] = useState<PlanPerson[] | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const link = plan ? planLink(plan) : null
  useEffect(() => {
    if (link) void QRCode.toDataURL(link, { margin: 2, width: 480 }).then(setQr)
    setCopied(false)
  }, [link])
  useEffect(() => {
    if (id && userId) planPeople(id).then(setPeople, () => setPeople(null))
  }, [id, userId])

  if (plan === undefined) return null
  if (!plan || !id) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-3">
        <p className="text-slate-600">This plan is not on this device. It may have been deleted.</p>
        <Link to="/" className="text-teal-700 underline">
          Events
        </Link>
      </div>
    )
  }
  const mine = plan.createdBy === userId
  const day = visitDay(plan, visits)
  const current = visits.find((v) => v.id === visitId(plan.id, day))
  const today = localDate(new Date())
  const small = 'rounded px-3 py-1.5 font-semibold disabled:opacity-50'

  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setConfirming(null)
    try {
      await work()
    } catch (e) {
      setError(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : 'This needs an internet connection.')
    } finally {
      setBusy(false)
    }
  }
  const remove = (who: string) =>
    act(async () => {
      await removeFromPlan(id, who)
      if (who === userId) navigate('/', { replace: true })
      else setPeople(await planPeople(id))
    })

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4 text-sm">
      <header className="flex flex-col gap-1">
        <Link to="/" className="text-slate-600 underline">
          ← Events
        </Link>
        <h1 className="text-xl font-bold">{plan.title}</h1>
        <p className="text-slate-600">{describeDates(plan)}</p>
      </header>

      <div className="flex flex-col gap-1">
        <ShapeMap footprint={plan.footprint} className="isolate h-64 overflow-hidden rounded-lg" />
        <p className="text-xs text-slate-600">
          {plan.footprint.slice(0, 4).map(describeShape).join(' · ')}
          {plan.footprint.length > 4 && ` · ${plan.footprint.length - 4} more`}
          {plan.surveyWidthM && ` · ${plan.surveyWidthM} m wide`} · prompts within {plan.promptM < 1000 ? `${plan.promptM} m` : `${plan.promptM / 1000} km`}
        </p>
      </div>

      {error && <p className="text-red-700">{error}</p>}

      <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
        <p>
          Scan any new tag here on {plan.startsOn === plan.endsOn ? 'that day' : 'those days'} and SpeciMap asks whether to record for this event.
          The first person to say yes starts it.
        </p>
        {!current?.eventEnd && (
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const v = await startVisit(plan, day)
                if (navigator.onLine) void syncAll()
                navigate(`/event/${v}`)
              })
            }
            className={`${small} self-start bg-white ring-1 ring-inset ring-slate-300`}
          >
            {current ? 'Join the current visit' : today < plan.startsOn || today > plan.endsOn ? 'Start now anyway' : 'Start now without scanning'}
          </button>
        )}
      </section>

      <Section title={`Team${people ? ` (${people.length})` : ''}`}>
        {!people && <p className="text-slate-600">The team list needs an internet connection.</p>}
        <ul>
          {people?.map((p) => (
            <li key={p.user_id} className="flex items-center justify-between gap-2 border-t border-slate-200 py-2 first:border-0">
              <span>
                {p.user_id === userId ? 'You' : p.name}
                {p.owner && <span className="text-slate-600"> · owner</span>}
              </span>
              {!p.owner && (mine || p.user_id === userId) && (
                <button onClick={() => setConfirming(p.user_id)} className="text-slate-600 underline">
                  {p.user_id === userId ? 'Leave' : 'Remove'}
                </button>
              )}
            </li>
          ))}
        </ul>
        {confirming && confirming !== 'delete' && (
          <div className="flex flex-col gap-2 rounded bg-amber-100 p-3 text-amber-900">
            <p>
              {confirming === userId
                ? 'Leave this plan? You are no longer prompted for it. Visits you took part in stay shared.'
                : 'Remove this person? They are no longer prompted, and the invitation link changes. Visits they took part in stay shared with them.'}
            </p>
            <span className="flex gap-2">
              <button onClick={() => setConfirming(null)} className={`${small} bg-white ring-1 ring-inset ring-amber-300`}>
                Cancel
              </button>
              <button disabled={busy} onClick={() => void remove(confirming)} className={`${small} bg-red-700 text-white`}>
                {confirming === userId ? 'Leave' : 'Remove'}
              </button>
            </span>
          </div>
        )}
        <div className="flex flex-col items-center gap-2 border-t border-slate-200 pt-3 text-center">
          <p className="font-semibold">Invite your team</p>
          {qr && <img src={qr} alt="QR code to join this plan" className="w-48 rounded-lg ring-1 ring-slate-300" />}
          <button
            onClick={() => void navigator.clipboard.writeText(link!).then(() => setCopied(true), () => setError(`Copy this link: ${link}`))}
            className={`${small} bg-teal-700 text-white`}
          >
            {copied ? 'Link copied' : 'Copy the invitation link'}
          </button>
          <p className="text-slate-600">
            Each person opens it once on the phone they collect with, before going into the field. Anyone with the link can join.
          </p>
        </div>
      </Section>

      <Section title={`Visits (${visits.length})`}>
        {!visits.length && <p className="text-slate-600">None yet.</p>}
        <ul>
          {visits.map((v) => (
            <li key={v.id} className="border-t border-slate-200 py-2 first:border-0">
              <Link to={`/event/${v.id}`} className="text-teal-700 underline">
                {new Date(v.eventDate).toLocaleString()}
              </Link>
              {!v.eventEnd && <span className="text-slate-600"> · open</span>}
            </li>
          ))}
        </ul>
      </Section>

      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {mine && (
          <Link to={`/plan/${id}/edit`} className="text-teal-700 underline">
            Change this plan
          </Link>
        )}
        <Link to={`/plan/new?copy=${id}`} className="text-teal-700 underline">
          Copy to new dates
        </Link>
        {mine && (
          <button onClick={() => setConfirming('delete')} className="text-slate-600 underline">
            Delete
          </button>
        )}
      </div>
      {confirming === 'delete' && (
        <div className="flex flex-col gap-2 rounded-lg bg-amber-100 p-4 text-amber-900">
          <p>Delete this plan for the whole team? Visits already made, and their specimens, are kept.</p>
          <span className="flex gap-2">
            <button onClick={() => setConfirming(null)} className={`${small} bg-white ring-1 ring-inset ring-amber-300`}>
              Cancel
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await deletePlan(id)
                  navigate('/', { replace: true })
                })
              }
              className={`${small} bg-red-700 text-white`}
            >
              Delete plan
            </button>
          </span>
        </div>
      )}
    </div>
  )
}
