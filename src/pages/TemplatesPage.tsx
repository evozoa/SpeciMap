import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { db } from '../db/schema'
import { cleanPrompt, templateProblem, type NoteTemplate, type Prompt, type PromptType } from '../notes/model'
import { STARTERS } from '../notes/starters'
import { deleteTemplate, saveTemplate } from '../notes/store'

const count = (t: NoteTemplate) => `${t.prompts.length} prompt${t.prompts.length === 1 ? '' : 's'}`

/** /templates */
export default function TemplatesPage() {
  const own = useLiveQuery(async () => (await db.templates.toArray()).sort((a, b) => a.name.localeCompare(b.name)), [])
  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4 text-sm">
      <header className="flex items-center justify-between">
        <Link to="/" className="text-slate-600 underline">
          ← Events
        </Link>
        <h1 className="text-xl font-bold">Field note templates</h1>
      </header>
      <p className="text-slate-600">A template is a set of prompts to answer on an event. Short ones get filled in: aim for 5 to 8 prompts that matter to you.</p>
      <Link to="/templates/new" className="rounded-lg bg-teal-700 px-4 py-3 text-center font-semibold text-white">
        Make a template
      </Link>
      {!!own?.length && <h2 className="font-semibold">Yours</h2>}
      {own?.map((t) => (
        <Link key={t.id} to={`/templates/${t.id}`} className="flex justify-between gap-3 rounded-lg bg-sky-50 p-4">
          <span className="font-semibold text-teal-700 underline">{t.name}</span>
          <span className="text-slate-600">{count(t)}</span>
        </Link>
      ))}
      <h2 className="font-semibold">Starters</h2>
      {STARTERS.map((t) => (
        <div key={t.id} className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4">
          <div className="flex justify-between gap-3">
            <span className="font-semibold">{t.name}</span>
            <Link to={`/templates/new?from=${t.id}`} className="text-teal-700 underline">
              Copy and change
            </Link>
          </div>
          <span className="text-xs text-slate-600">{t.prompts.map((p) => p.label).join(', ')}</span>
        </div>
      ))}
    </div>
  )
}

const TYPES: Record<PromptType, string> = {
  choice: 'Pick one from a list',
  choices: 'Pick any from a list',
  number: 'Number',
  range: 'Range (from, to)',
  text: 'Text',
}
const field = 'rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500'

function PromptEditor({ prompt: p, onChange }: { prompt: Prompt; onChange: (p: Prompt) => void }) {
  const set = (c: Partial<Prompt>) => onChange({ ...p, ...c })
  const lists = p.type === 'choice' || p.type === 'choices'
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          Prompt
          <input maxLength={100} value={p.label} onChange={(e) => set({ label: e.target.value })} placeholder="e.g. Shade cover" className={field} />
        </label>
        <label className="flex flex-col gap-1">
          Answer
          <select value={p.type} onChange={(e) => set({ type: e.target.value as PromptType })} className={field}>
            {Object.entries(TYPES).map(([v, name]) => (
              <option key={v} value={v}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {lists && (
        <label className="flex flex-col gap-1">
          Choices, one per line
          <textarea rows={Math.max(3, Math.min(10, (p.options?.length ?? 0) + 1))} value={(p.options ?? []).join('\n')} onChange={(e) => set({ options: e.target.value.split('\n') })} className={field} />
          <span className="text-xs text-slate-600">"Other" and "Not assessed" are always offered.</span>
        </label>
      )}
      {(p.type === 'number' || p.type === 'range') && (
        <label className="flex flex-col gap-1">
          Units, separated by commas
          <input value={(p.units ?? []).join(',')} onChange={(e) => set({ units: e.target.value.split(',') })} placeholder="e.g. m, ft (blank for a count)" className={field} />
        </label>
      )}
      {p.type === 'range' && (
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={!!p.depth} onChange={(e) => set({ depth: e.target.checked })} className="h-5 w-5 accent-teal-700" />
          This is the depth sampled (exported as the Darwin Core depth)
        </label>
      )}
      <label className="flex flex-col gap-1">
        Help text (optional)
        <input maxLength={200} value={p.hint ?? ''} onChange={(e) => set({ hint: e.target.value })} className={field} />
      </label>
    </div>
  )
}

/** /templates/new (optionally ?from=<starter>) and /templates/:id */
export function TemplateEditPage() {
  const { id } = useParams<{ id: string }>()
  const from = useSearchParams()[0].get('from')
  const isNew = id === 'new'
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const [t, setT] = useState<NoteTemplate | null | undefined>(undefined)
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [t])
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    void (async () => {
      if (!isNew) return setT((await db.templates.get(id!)) ?? null)
      const s = STARTERS.find((x) => x.id === from)
      setT({ id: crypto.randomUUID(), name: s ? `My ${s.name[0].toLowerCase() === 'e' ? s.name : s.name.toLowerCase()}` : '', prompts: s?.prompts ?? [] })
    })()
  }, [id, isNew, from])

  if (!loading && !session) {
    stashResumePath(`/templates/${id}`)
    return <Navigate to="/auth" replace />
  }
  if (t === undefined) return null
  if (t === null) return <Navigate to="/templates" replace />
  const setPrompts = (prompts: Prompt[]) => setT({ ...t, prompts })

  function move(i: number, by: number) {
    const next = [...t!.prompts]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    setPrompts(next)
  }
  function add() {
    const key = crypto.randomUUID()
    setPrompts([...t!.prompts, { key, label: '', type: 'choice', options: [] }])
    setOpen(key)
  }
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await work()
      navigate('/templates', { replace: true })
    } catch (e) {
      setError(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : 'Saving a template needs an internet connection.')
      setBusy(false)
    }
  }
  function save() {
    const clean = { ...t!, prompts: t!.prompts.map(cleanPrompt) }
    const problem = templateProblem(clean)
    if (problem) return setError(problem)
    void act(() => saveTemplate(clean, session!.user.id))
  }

  const small = 'rounded bg-white px-2.5 py-1.5 ring-1 ring-inset ring-slate-300 disabled:opacity-40'
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col gap-4 p-4 text-sm">
      <header className="flex items-center justify-between">
        <Link to="/templates" className="text-slate-600 underline">
          ← Templates
        </Link>
        <h1 className="text-xl font-bold">{isNew ? 'New template' : 'Change template'}</h1>
      </header>
      <label className="flex flex-col gap-1 rounded-lg bg-sky-50 p-4">
        Name
        <input maxLength={100} value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder="e.g. Headwater streams" className={field} />
      </label>
      <p className="text-slate-600">
        {count(t)}. {t.prompts.length > 12 && 'That is a lot to answer in the field; consider removing those you never use.'}
      </p>
      {t.prompts.map((p, i) => (
        <section key={p.key} className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4">
          <div className="flex items-center justify-between gap-2">
            <button onClick={() => setOpen(open === p.key ? null : p.key)} aria-expanded={open === p.key} className="min-w-0 flex-1 text-left">
              <span className="font-semibold">{p.label || 'New prompt'}</span>
              <span className="block truncate text-xs text-slate-600">
                {TYPES[p.type]}
                {p.type.startsWith('choice') && !!p.options?.length && `: ${p.options.filter((o) => o.trim()).join(', ')}`}
                {(p.type === 'number' || p.type === 'range') && !!p.units?.length && ` in ${p.units.map((u) => u.trim()).filter(Boolean).join(' or ')}`}
              </span>
            </button>
            <span className="flex shrink-0 gap-1">
              <button aria-label={`Move ${p.label} up`} disabled={i === 0} onClick={() => move(i, -1)} className={small}>
                ↑
              </button>
              <button aria-label={`Move ${p.label} down`} disabled={i === t.prompts.length - 1} onClick={() => move(i, 1)} className={small}>
                ↓
              </button>
              <button aria-label={`Remove ${p.label}`} onClick={() => setPrompts(t.prompts.filter((x) => x.key !== p.key))} className={small}>
                ✕
              </button>
            </span>
          </div>
          {open === p.key && <PromptEditor prompt={p} onChange={(n) => setPrompts(t.prompts.map((x) => (x.key === p.key ? n : x)))} />}
        </section>
      ))}
      <button onClick={add} className="rounded-lg bg-white px-4 py-3 font-semibold ring-1 ring-inset ring-slate-300">
        Add a prompt
      </button>
      {error && <p className="text-red-700">{error}</p>}
      <button disabled={busy} onClick={save} className="rounded-lg bg-teal-700 px-4 py-3 text-base font-semibold text-white disabled:opacity-50">
        {busy ? 'Saving…' : 'Save template'}
      </button>
      {!isNew && (
        <>
          <p className="text-xs text-slate-600">Notes already taken keep the prompts they had. A plan that uses this template gets the new version when you next save the plan.</p>
          {deleting ? (
            <div className="flex flex-col gap-2 rounded-lg bg-amber-100 p-4 text-amber-900">
              <p>Delete this template? Notes already taken with it are kept.</p>
              <span className="flex gap-2">
                <button onClick={() => setDeleting(false)} className="rounded bg-white px-3 py-1.5 font-semibold ring-1 ring-inset ring-amber-300">
                  Cancel
                </button>
                <button disabled={busy} onClick={() => void act(() => deleteTemplate(t.id))} className="rounded bg-red-700 px-3 py-1.5 font-semibold text-white">
                  Delete
                </button>
              </span>
            </div>
          ) : (
            <button onClick={() => setDeleting(true)} className="self-start text-slate-600 underline">
              Delete this template
            </button>
          )}
        </>
      )}
    </div>
  )
}
