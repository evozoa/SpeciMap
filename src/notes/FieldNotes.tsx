/** The electronic field notes on an event: choose templates, answer prompts. */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { LocalEvent } from '../db/schema'
import { eventSync } from '../sync/triggers'
import { describeAnswer, MAX_TEXT, parseNumber, type Answer, type NoteSheet, type Prompt } from './model'
import { addSheet, lastUnits, removeSheet, setAnswer, templatesFor } from './store'

const kick = () => void eventSync.kick()
const field = 'min-w-0 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500'

interface ControlProps {
  prompt: Prompt
  answer: Answer | undefined
  unit: string
  save: (a: Answer | null) => void
}

const OTHER = '\u0000other'
const NA = '\u0000na'

/** Pick one from a dropdown, with room for an answer not on the list. */
function Choice({ prompt, answer, save }: ControlProps) {
  const options = prompt.options ?? []
  const picked = answer && 'picked' in answer ? answer.picked[0] : undefined
  const isOther = picked != null && !options.includes(picked)
  const [other, setOther] = useState(isOther ? picked : '')
  const [writing, setWriting] = useState(false)
  const value = answer && 'na' in answer ? NA : writing || isOther ? OTHER : (picked ?? '')
  return (
    <div className="flex flex-col gap-2">
      <select
        aria-label={prompt.label}
        value={value}
        onChange={(e) => {
          const v = e.target.value
          setWriting(v === OTHER)
          if (v === NA) save({ na: true })
          else if (v === OTHER) save(other.trim() ? { picked: [other.trim()] } : null)
          else save(v ? { picked: [v] } : null)
        }}
        className={field}
      >
        <option value="">Choose…</option>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
        <option value={OTHER}>Other…</option>
        <option value={NA}>Not assessed</option>
      </select>
      {value === OTHER && (
        <input
          aria-label={`${prompt.label}: other`}
          autoFocus={writing}
          maxLength={200}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onBlur={() => save(other.trim() ? { picked: [other.trim()] } : null)}
          placeholder="Describe"
          className={field}
        />
      )}
    </div>
  )
}

/** Pick several. "None" stands alone. */
function Choices({ prompt, answer, save }: ControlProps) {
  const options = prompt.options ?? []
  const picked = answer && 'picked' in answer ? answer.picked : []
  const extra = picked.filter((p) => !options.includes(p))
  const [other, setOther] = useState(extra.join(', '))
  const set = (next: string[]) => save(next.length ? { picked: next } : null)
  function toggle(o: string) {
    if (picked.includes(o)) return set(picked.filter((p) => p !== o))
    set(o === 'None' ? ['None'] : [...picked.filter((p) => p !== 'None'), o])
  }
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={prompt.label}>
      {options.map((o) => {
        const on = picked.includes(o)
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(o)}
            className={`rounded-full px-3 py-2 ${on ? 'bg-teal-700 font-semibold text-white' : 'bg-white ring-1 ring-inset ring-slate-300'}`}
          >
            {o}
          </button>
        )
      })}
      <input
        aria-label={`${prompt.label}: other`}
        maxLength={200}
        value={other}
        onChange={(e) => setOther(e.target.value)}
        onBlur={() => {
          const typed = other.split(',').map((s) => s.trim()).filter(Boolean)
          if (typed.join() !== extra.join()) set([...new Set([...picked.filter((p) => options.includes(p) && (p !== 'None' || !typed.length)), ...typed])])
        }}
        placeholder="Other"
        className="min-w-28 flex-1 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500"
      />
    </div>
  )
}

/** A number, or a range of two, with its unit. */
function Numbers({ prompt, answer, unit: usual, save }: ControlProps) {
  const range = prompt.type === 'range'
  const given = answer && 'unit' in answer ? answer : undefined
  const units = [...new Set([...(prompt.units ?? []), ...(given?.unit ? [given.unit] : [])])]
  const [a, setA] = useState(given ? String('min' in given ? given.min : given.value) : '')
  const [b, setB] = useState(given && 'min' in given && given.max !== given.min ? String(given.max) : '')
  const [unit, setUnit] = useState(given?.unit ?? usual)
  useEffect(() => {
    if (!given) setUnit(usual)
    // The remembered unit arrives after the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usual])
  const [x, y] = [parseNumber(a), parseNumber(b)]
  const bad = (a.trim() !== '' && x == null) || (b.trim() !== '' && y == null)

  function commit(u = unit) {
    if (bad) return
    const one = x ?? y
    if (one == null) return save(null)
    // One number in a range is both ends; two are put in order.
    save(range ? { min: Math.min(one, y ?? one), max: Math.max(one, y ?? one), unit: u } : { value: one, unit: u })
  }
  const input = (value: string, set: (v: string) => void, label: string, hint: string) => (
    <input aria-label={label} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} onBlur={() => commit()} placeholder={hint} className={`${field} w-20 flex-1`} />
  )
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        {input(a, setA, range ? `${prompt.label}: from` : prompt.label, range ? 'From' : '')}
        {range && <span className="text-slate-600">to</span>}
        {range && input(b, setB, `${prompt.label}: to`, 'To')}
        {units.length > 1 ? (
          <select
            aria-label={`${prompt.label}: unit`}
            value={unit}
            onChange={(e) => {
              setUnit(e.target.value)
              commit(e.target.value)
            }}
            className={field}
          >
            {units.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        ) : (
          units[0] && <span className="text-slate-600">{units[0]}</span>
        )}
      </div>
      {bad && <span className="text-xs text-red-700">Use numbers only, such as 1.5. This is not saved yet.</span>}
    </div>
  )
}

function Text({ prompt, answer, save }: ControlProps) {
  const saved = answer && 'text' in answer ? answer.text : ''
  const [value, setValue] = useState(saved)
  return (
    <input
      aria-label={prompt.label}
      maxLength={MAX_TEXT}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value.trim() !== saved && save(value.trim() ? { text: value.trim() } : null)}
      className={field}
    />
  )
}

const CONTROL = { choice: Choice, choices: Choices, number: Numbers, range: Numbers, text: Text }

function Question({ eventId, sheet, prompt, units }: { eventId: string; sheet: NoteSheet; prompt: Prompt; units: Record<string, string> }) {
  const answer = sheet.answers[prompt.key]
  const na = !!answer && 'na' in answer
  const last = units[prompt.key]
  const unit = last && prompt.units?.includes(last) ? last : (prompt.units?.[0] ?? '')
  const save = (a: Answer | null) => {
    if (JSON.stringify(a ?? undefined) === JSON.stringify(answer)) return
    void setAnswer(eventId, sheet.id, prompt.key, a).then(kick)
  }
  const Control = CONTROL[prompt.type] ?? Text
  return (
    <div className="flex flex-col gap-1 border-t border-slate-200 pt-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{prompt.label}</span>
        {prompt.type !== 'choice' && (
          <button type="button" aria-pressed={na} onClick={() => save(na ? null : { na: true })} className={`shrink-0 text-xs ${na ? 'font-semibold text-teal-700' : 'text-slate-600 underline'}`}>
            {na ? '✓ Not assessed (undo)' : 'Not assessed'}
          </button>
        )}
      </div>
      {prompt.hint && <span className="text-xs text-slate-600">{prompt.hint}</span>}
      {(!na || prompt.type === 'choice') && <Control prompt={prompt} answer={answer} unit={unit} save={save} />}
    </div>
  )
}

function Sheet({ event, sheet, mine, units }: { event: LocalEvent; sheet: NoteSheet; mine: boolean; units: Record<string, string> }) {
  const [removing, setRemoving] = useState(false)
  const answered = sheet.prompts.filter((p) => sheet.answers[p.key]).length
  return (
    <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">{sheet.name}</h2>
        <span className="text-xs text-slate-600">
          {answered} of {sheet.prompts.length} answered
        </span>
      </div>
      {!mine ? (
        <dl className="flex flex-col gap-2">
          {answered === 0 && <p className="text-slate-600">Nothing filled in yet.</p>}
          {sheet.prompts
            .filter((p) => sheet.answers[p.key])
            .map((p) => (
              <div key={p.key} className="flex justify-between gap-3 border-t border-slate-200 pt-2">
                <dt className="text-slate-600">{p.label}</dt>
                <dd className="text-right">{describeAnswer(sheet.answers[p.key])}</dd>
              </div>
            ))}
        </dl>
      ) : (
        <>
          <p className="text-xs text-slate-600">Answer what is useful; all are optional. Choose "Not assessed" where a blank could be read as "none".</p>
          {sheet.prompts.map((p) => (
            <Question key={p.key} eventId={event.id} sheet={sheet} prompt={p} units={units} />
          ))}
          {removing ? (
            <div className="flex flex-col gap-2 rounded bg-amber-100 p-3 text-amber-900">
              <p>Remove "{sheet.name}"{answered > 0 && ` and its ${answered} answer${answered === 1 ? '' : 's'}`}?</p>
              <span className="flex gap-2">
                <button type="button" onClick={() => setRemoving(false)} className="rounded bg-white px-3 py-1.5 font-semibold ring-1 ring-inset ring-amber-300">
                  Cancel
                </button>
                <button type="button" onClick={() => void removeSheet(event.id, sheet.id).then(kick)} className="rounded bg-red-700 px-3 py-1.5 font-semibold text-white">
                  Remove
                </button>
              </span>
            </div>
          ) : (
            <button type="button" onClick={() => setRemoving(true)} className="self-start text-slate-600 underline">
              Remove these prompts
            </button>
          )}
        </>
      )}
    </section>
  )
}

export default function FieldNotes({ event, mine, userId }: { event: LocalEvent; mine: boolean; userId: string | undefined }) {
  const sheets = event.fieldData ?? []
  const groups = useLiveQuery(() => (mine ? templatesFor(event, userId) : []), [event.id, event.parentEventId, mine, userId], [])
  const units = useLiveQuery(() => lastUnits(), [], {})
  const [adding, setAdding] = useState(false)
  return (
    <>
      {sheets.map((s) => (
        <Sheet key={s.id} event={event} sheet={s} mine={mine} units={units} />
      ))}
      {mine &&
        (sheets.length && !adding ? (
          <button type="button" onClick={() => setAdding(true)} className="rounded-lg bg-white px-4 py-3 text-sm font-semibold ring-1 ring-inset ring-slate-300">
            Add more prompts, such as another eDNA filter
          </button>
        ) : (
          <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4 text-sm">
            <h2 className="font-semibold">Field notes</h2>
            <p className="text-slate-600">Choose a set of prompts, such as depth and substrate.</p>
            {groups.map((g) => (
              <div key={g.title} className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold text-slate-600">{g.title}</h3>
                <div className="flex flex-wrap gap-2">
                  {g.templates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setAdding(false)
                        void addSheet(event.id, t).then(kick)
                      }}
                      className="rounded bg-white px-3 py-2 font-semibold ring-1 ring-inset ring-slate-300"
                    >
                      {t.name}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))}
    </>
  )
}
