/** The choice of who is prompted to join a shared event: how far, until when. */
import { localInput } from '../lib/localInput'
import { RADII } from './store'

export interface Prompting {
  nearby: boolean
  radiusM: number
  /** As in a datetime-local input. */
  until: string
}

export const inHours = (h: number) => localInput(new Date(Date.now() + h * 3_600_000).toISOString())

export default function JoinPrompts({ value, onChange }: { value: Prompting; onChange: (next: Prompting) => void }) {
  const field = 'rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2'
  const radii = RADII.some((r) => r.m === value.radiusM) ? RADII : [...RADII, { m: value.radiusM, label: value.radiusM < 1000 ? `${value.radiusM} m` : `${value.radiusM / 1000} km`, hint: 'current' }]
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-3">
        <input type="checkbox" checked={value.nearby} onChange={(e) => onChange({ ...value, nearby: e.target.checked })} className="h-5 w-5 accent-teal-700" />
        <span>
          Suggest this event to SpeciMap users nearby
          <span className="block text-xs text-slate-600">
            They see its name, your name and roughly how far away it is. They can ask to join; you decide.
          </span>
        </span>
      </label>
      {value.nearby && (
        <>
          <label className="flex flex-col gap-1">
            Anyone within
            <select value={value.radiusM} onChange={(e) => onChange({ ...value, radiusM: Number(e.target.value) })} className={field}>
              {radii.map((r) => (
                <option key={r.m} value={r.m}>
                  {r.label}: {r.hint}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Until
            <input type="datetime-local" value={value.until} onChange={(e) => e.target.value && onChange({ ...value, until: e.target.value })} className={field} />
          </label>
          <div className="flex flex-wrap gap-2 text-xs">
            {[
              { h: 4, label: '4 hours' },
              { h: 12, label: '12 hours' },
              { h: 24, label: '24 hours' },
              { h: 72, label: '3 days' },
              { h: 168, label: '1 week' },
            ].map(({ h, label }) => (
              <button key={h} type="button" onClick={() => onChange({ ...value, until: inHours(h) })} className="rounded-full bg-white ring-1 ring-inset ring-slate-300 px-3 py-1.5">
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
