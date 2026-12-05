import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { db } from '../db/schema'
import { STARTERS } from '../notes/starters'
import { savePlan, type PlanInput } from '../plans/api'
import { pointRadius } from '../plans/geo'
import ShapeEditor from '../plans/ShapeEditor'
import { localDate } from '../plans/store'

const PROMPT_DISTANCES = [50, 100, 250, 500, 1000, 5000]

const blank = (): PlanInput => ({
  id: crypto.randomUUID(),
  title: '',
  startsOn: localDate(new Date()),
  endsOn: localDate(new Date()),
  perDay: true,
  footprint: [],
  decimalLatitude: 0,
  decimalLongitude: 0,
  coordinateUncertaintyInMeters: null,
  surveyWidthM: null,
  promptM: 50,
  nearby: false,
  locality: '',
  waterBody: '',
  county: '',
  stateProvince: '',
  countryCode: '',
  habitat: '',
  samplingProtocol: '',
  eventRemarks: '',
  templates: [],
})

const field = 'rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500'

function Label({ name, term, children }: { name: string; term?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span>
        {name} {term && <span className="text-xs text-slate-600">({term})</span>}
      </span>
      {children}
    </label>
  )
}

/** /plan/new (optionally ?copy=<plan>) and /plan/:id/edit */
export default function PlanEditPage() {
  const { id } = useParams<{ id: string }>()
  const copy = useSearchParams()[0].get('copy')
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const [plan, setPlan] = useState<PlanInput | null | undefined>(undefined)
  const own = useLiveQuery(() => db.templates.toArray(), [])
  const [start, setStart] = useState<{ lat: number; lng: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      // Open the map where this person last worked.
      const last = await db.records.orderBy('capturedAt').last()
      if (last) setStart({ lat: last.lat, lng: last.lng })
      const from = id ?? copy
      if (!from) return setPlan(blank())
      const p = await db.plans.get(from)
      if (!p) return setPlan(null)
      const { createdBy: _by, code: _code, ...rest } = p
      setPlan(id ? rest : { ...rest, id: crypto.randomUUID(), startsOn: localDate(new Date()), endsOn: localDate(new Date()) })
    })()
  }, [id, copy])

  if (!loading && !session) {
    stashResumePath(id ? `/plan/${id}/edit` : '/plan/new')
    return <Navigate to="/auth" replace />
  }
  if (plan === undefined) return null
  if (plan === null) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-3">
        <p className="text-slate-600">Plan not found on this device.</p>
        <Link to="/" className="text-teal-700 underline">
          Events
        </Link>
      </div>
    )
  }
  // The user's own and the starters, plus any the plan holds a copy of.
  const choices = [...(own ?? []), ...STARTERS, ...(plan.templates ?? [])].filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i)
  const set = (changes: Partial<PlanInput>) => setPlan({ ...plan, ...changes })
  const hasLine = plan.footprint.some((s) => s.type === 'LineString')

  async function save() {
    if (!plan || !session) return
    if (!plan.footprint.length) return setError('Draw where the event will be, or load a file.')
    if (plan.endsOn < plan.startsOn) return setError('The last day is before the first.')
    setBusy(true)
    setError(null)
    try {
      const p = pointRadius(plan.footprint)
      await savePlan(
        {
          ...plan,
          surveyWidthM: hasLine ? plan.surveyWidthM : null,
          // The latest version of each chosen template.
          templates: (plan.templates ?? []).map((t) => choices.find((x) => x.id === t.id) ?? t),
          decimalLatitude: p.lat,
          decimalLongitude: p.lng,
          coordinateUncertaintyInMeters: p.radiusM,
        },
        session.user.id,
        !id,
      )
      navigate(`/plan/${plan.id}`, { replace: true })
    } catch (e) {
      setError(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : 'Saving a plan needs an internet connection.')
      setBusy(false)
    }
  }

  return (
    <form
      className="mx-auto flex min-h-full max-w-6xl flex-col gap-4 p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <header className="flex items-center justify-between">
        <Link to={id ? `/plan/${id}` : '/'} className="text-slate-600 underline">
          ← {id ? 'Plan' : 'Events'}
        </Link>
        <h1 className="text-xl font-bold">{id ? 'Change plan' : 'Plan an event'}</h1>
      </header>
      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
          <h2 className="font-semibold">Where</h2>
          <p className="text-slate-600">Use a line for a road, stream or transect, and an area for a lake, park or plot. You can add several.</p>
          <ShapeEditor value={plan.footprint} onChange={(footprint) => set({ footprint })} start={start} />
        </section>
        <div className="flex flex-col gap-4">
          <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
            <Label name="Name">
              <input required maxLength={200} value={plan.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Highway 50 roadkill survey" className={field} />
            </Label>
            <div className="grid grid-cols-2 gap-3">
              <Label name="First day">
                <input type="date" required value={plan.startsOn} onChange={(e) => set({ startsOn: e.target.value, endsOn: plan.endsOn < e.target.value ? e.target.value : plan.endsOn })} className={field} />
              </Label>
              <Label name="Last day">
                <input type="date" required min={plan.startsOn} value={plan.endsOn} onChange={(e) => set({ endsOn: e.target.value })} className={field} />
              </Label>
            </div>
            {plan.endsOn > plan.startsOn && (
              <fieldset className="flex flex-col gap-2">
                {[
                  { v: true, name: 'A new event each day', hint: 'For a survey you repeat. Days without a scan make no event.' },
                  { v: false, name: 'One event for all these days', hint: 'For a bioblitz or expedition.' },
                ].map((o) => (
                  <label key={o.name} className="flex items-start gap-3">
                    <input type="radio" name="per-day" checked={plan.perDay === o.v} onChange={() => set({ perDay: o.v })} className="mt-0.5 h-5 w-5 accent-teal-700" />
                    <span>
                      {o.name}
                      <span className="block text-xs text-slate-600">{o.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
          </section>
          <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
            <h2 className="font-semibold">Prompting in the field</h2>
            {hasLine && (
              <Label name="Width surveyed along lines, in metres">
                <input
                  type="number"
                  min="0.1"
                  step="any"
                  value={plan.surveyWidthM ?? ''}
                  onChange={(e) => set({ surveyWidthM: e.target.value ? Number(e.target.value) : null })}
                  placeholder="e.g. 4"
                  className={field}
                />
              </Label>
            )}
            <Label name="Prompt people who scan a tag within">
              <select value={plan.promptM} onChange={(e) => set({ promptM: Number(e.target.value) })} className={field}>
                {[...new Set([...PROMPT_DISTANCES, plan.promptM])].sort((a, b) => a - b).map((m) => (
                  <option key={m} value={m}>
                    {m < 1000 ? `${m} m` : `${m / 1000} km`} of it
                  </option>
                ))}
              </select>
            </Label>
            <p className="text-xs text-slate-600">
              Phone GPS is often off by 5 m or more, so this is wider than the surveyed width. It does not change the recorded width.
            </p>
            <label className="flex items-start gap-3">
              <input type="checkbox" checked={plan.nearby} onChange={(e) => set({ nearby: e.target.checked })} className="mt-0.5 h-5 w-5 accent-teal-700" />
              <span>
                Also suggest it to people who were not invited
                <span className="block text-xs text-slate-600">Once someone has started it. They can ask to join; you decide.</span>
              </span>
            </label>
          </section>
          <section className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4">
            <h2 className="font-semibold">Field note templates</h2>
            <p className="text-xs text-slate-600">
              Offered to your team first. Each person picks their own.{' '}
              <Link to="/templates" target="_blank" className="text-teal-700 underline">
                Make or change templates
              </Link>
            </p>
            {choices.map((t) => (
              <label key={t.id} className="flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={!!plan.templates?.some((x) => x.id === t.id)}
                  onChange={(e) =>
                    set({ templates: e.target.checked ? [...(plan.templates ?? []), t] : (plan.templates ?? []).filter((x) => x.id !== t.id) })
                  }
                  className="h-5 w-5 accent-teal-700"
                />
                {t.name}
              </label>
            ))}
          </section>
          <details className="rounded-lg bg-sky-50 p-4">
            <summary className="cursor-pointer font-semibold">Place and method (optional)</summary>
            <div className="mt-3 flex flex-col gap-3">
              <p className="text-xs text-slate-600">Used for everyone whose own field notes leave these blank.</p>
              <Label name="Locality" term="locality">
                <input value={plan.locality} onChange={(e) => set({ locality: e.target.value })} className={field} />
              </Label>
              <div className="grid grid-cols-2 gap-3">
                <Label name="Water body" term="waterBody">
                  <input value={plan.waterBody} onChange={(e) => set({ waterBody: e.target.value })} className={field} />
                </Label>
                <Label name="County" term="county">
                  <input value={plan.county} onChange={(e) => set({ county: e.target.value })} className={field} />
                </Label>
                <Label name="State" term="stateProvince">
                  <input value={plan.stateProvince} onChange={(e) => set({ stateProvince: e.target.value })} className={field} />
                </Label>
                <Label name="Country code" term="countryCode">
                  <input value={plan.countryCode} onChange={(e) => set({ countryCode: e.target.value })} placeholder="US" className={field} />
                </Label>
              </div>
              <Label name="Habitat" term="habitat">
                <input value={plan.habitat} onChange={(e) => set({ habitat: e.target.value })} className={field} />
              </Label>
              <Label name="Method" term="samplingProtocol">
                <input value={plan.samplingProtocol} onChange={(e) => set({ samplingProtocol: e.target.value })} placeholder="e.g. boat electrofishing" className={field} />
              </Label>
              <Label name="Remarks" term="eventRemarks">
                <textarea rows={3} value={plan.eventRemarks} onChange={(e) => set({ eventRemarks: e.target.value })} className={field} />
              </Label>
            </div>
          </details>
          {error && <p className="text-red-700">{error}</p>}
          <button disabled={busy} className="rounded-lg bg-teal-700 px-4 py-3 text-base font-semibold text-white disabled:opacity-50">
            {busy ? 'Saving…' : 'Save plan'}
          </button>
          {id && <p className="text-xs text-slate-600">Visits already made keep the place and shape they had.</p>}
        </div>
      </div>
    </form>
  )
}
