import type { LocalEvent, LocalRecord } from '../db/schema'
import { summarize } from '../notes/model'
import { teamExtent } from './summary'

const distinct = (v: string[]) => [...new Set(v.map((s) => s.trim()).filter(Boolean))].join('; ')
const far = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`)

/** What everyone's records say together. Worked out each time, so never out of date. */
export default function TeamSummary({
  event,
  notes,
  captures,
  nameOf,
}: {
  event: LocalEvent | null
  notes: LocalEvent[]
  captures: LocalRecord[]
  nameOf: (userId: string) => string
}) {
  const extent = teamExtent(event, notes, captures)
  if (!extent) return null
  const lines = summarize(notes.map((e) => ({ who: nameOf(e.createdBy), sheets: e.fieldData ?? [] })))
  const row = (label: string, text: string, by: { who: string; text: string }[] = []) =>
    text && (
      <div key={label} className="border-t border-slate-200 py-2 first:border-0">
        <div className="flex justify-between gap-3">
          <dt className="text-slate-600">{label}</dt>
          <dd className="text-right">{text}</dd>
        </div>
        {by.length > 0 && <dd className="mt-1 text-xs text-slate-600">{by.map((b) => `${b.who}: ${b.text}`).join(' · ')}</dd>}
      </div>
    )
  const who = (k: 'samplingProtocol' | 'samplingEffort') => notes.filter((e) => e[k].trim()).map((e) => ({ who: nameOf(e.createdBy), text: e[k].trim() }))
  const differ = (list: { who: string; text: string }[]) => (new Set(list.map((l) => l.text)).size > 1 ? list : [])
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4 text-sm">
      <h2 className="font-semibold">Team summary</h2>
      <p className="text-xs text-slate-600">From everyone's field notes and specimens. Each person's own notes stay as they wrote them.</p>
      <dl>
        {row('First record', new Date(extent.from).toLocaleString())}
        {extent.to !== extent.from && row('Last record', new Date(extent.to).toLocaleString())}
        {extent.places > 1 && row('Area covered', `${extent.places} positions, ${far(extent.acrossM)} across`)}
        {extent.outside != null && extent.outside > 0 && row('Outside the planned area', `${extent.outside} of ${extent.places} positions`)}
        {row('Methods', distinct(notes.map((e) => e.samplingProtocol)), differ(who('samplingProtocol')))}
        {row('Effort', distinct(notes.map((e) => e.samplingEffort)), differ(who('samplingEffort')))}
        {row('Habitat', distinct(notes.map((e) => e.habitat)))}
        {lines.map((l) => row(l.label, l.text, l.by))}
      </dl>
    </section>
  )
}
