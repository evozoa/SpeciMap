/** Electronic field notes: templates of prompts, and the answers on an event. Pure functions. */

export type PromptType = 'choice' | 'choices' | 'number' | 'range' | 'text'

export interface Prompt {
  /** Stable: the same key in two templates is the same question. */
  key: string
  label: string
  type: PromptType
  /** For choice (pick one) and choices (pick several). */
  options?: string[]
  /** For number and range; the first is the default. */
  units?: string[]
  hint?: string
  /** A range that is the depth sampled (dwc:minimum/maximumDepthInMeters). */
  depth?: boolean
}

export interface NoteTemplate {
  id: string
  name: string
  prompts: Prompt[]
}

/** No entry: not answered. `na`: looked at the prompt and did not assess it. */
export type Answer =
  | { na: true }
  | { text: string }
  | { picked: string[] }
  | { value: number; unit: string }
  | { min: number; max: number; unit: string }

/** One template filled in on an event, with the prompts as they were then. */
export interface NoteSheet {
  id: string
  template: string
  name: string
  prompts: Prompt[]
  answers: Record<string, Answer>
}

export const MAX_TEXT = 2000

// ---- Units -----------------------------------------------------------------

const METRES: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 }
const LITRES: Record<string, number> = { mL: 0.001, L: 1, gal: 3.785411784 }
const MINUTES: Record<string, number> = { s: 1 / 60, min: 1, h: 60 }

/** Convert between units of the same kind; null if they are not. */
export function convert(v: number, from: string, to: string): number | null {
  if (from === to) return v
  for (const t of [METRES, LITRES, MINUTES]) if (t[from] && t[to]) return (v * t[from]) / t[to]
  if (from === '°F' && to === '°C') return ((v - 32) * 5) / 9
  if (from === '°C' && to === '°F') return (v * 9) / 5 + 32
  return null
}

/** Drop the noise of unit conversion, without rounding what was measured. */
export const tidy = (v: number) => +v.toPrecision(6)

const num = (v: number) => String(tidy(v))

export function describeAnswer(a: Answer | undefined): string {
  if (!a) return ''
  if ('na' in a) return 'Not assessed'
  if ('text' in a) return a.text
  if ('picked' in a) return a.picked.join(', ')
  const unit = a.unit && (a.unit === '%' ? '%' : ` ${a.unit}`)
  if ('value' in a) return `${num(a.value)}${unit}`
  return a.min === a.max ? `${num(a.min)}${unit}` : `${num(a.min)}–${num(a.max)}${unit}`
}

/** Typed numbers: "1.5", "1,5" and "-2"; null for anything else. */
export function parseNumber(s: string): number | null {
  const t = s.trim().replace(/^(-?\d+),(\d{1,2})$/, '$1.$2')
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null
}

// ---- Depth -----------------------------------------------------------------

/** The depth sampled, over all of an event's sheets, in metres and as written. */
export function sampledDepth(sheets: NoteSheet[] | undefined): { min: number; max: number; verbatim: string } | null {
  let out: { min: number; max: number; verbatim: string } | null = null
  for (const s of sheets ?? []) {
    for (const p of s.prompts) {
      const a = s.answers[p.key]
      if (!p.depth || !a || !('min' in a)) continue
      const [lo, hi] = [convert(a.min, a.unit, 'm'), convert(a.max, a.unit, 'm')]
      if (lo == null || hi == null) continue
      const verbatim = describeAnswer(a)
      out = out
        ? { min: Math.min(out.min, lo), max: Math.max(out.max, hi), verbatim: `${out.verbatim} | ${verbatim}` }
        : { min: lo, max: hi, verbatim }
    }
  }
  return out && { ...out, min: tidy(out.min), max: tidy(out.max) }
}

// ---- A team's answers together ---------------------------------------------

export interface SummaryLine {
  key: string
  label: string
  /** Numbers of one kind as a range; choices as each one given. */
  text: string
  /** Each person's own answer, when they differ. */
  by: { who: string; text: string }[]
}

/**
 * What a team's notes say together, question by question. Ranges are joined
 * and choices listed; nothing is averaged or added up, because one person's
 * 4 seine hauls and another's 600 s of shocking have no total.
 */
export function summarize(notes: { who: string; sheets: NoteSheet[] }[]): SummaryLine[] {
  const rows = new Map<string, { label: string; given: { who: string; a: Exclude<Answer, { na: true }> }[] }>()
  for (const { who, sheets } of notes) {
    for (const s of sheets) {
      for (const p of s.prompts) {
        const a = s.answers[p.key]
        if (!a || 'na' in a) continue
        // Same key, different kind of answer (an edited template): keep apart.
        const kind = 'text' in a ? 'text' : 'picked' in a ? 'picked' : 'number'
        const k = `${p.key}/${kind}`
        const row = rows.get(k) ?? { label: p.label, given: [] }
        row.given.push({ who, a })
        rows.set(k, row)
      }
    }
  }
  return [...rows].map(([key, { label, given }]) => {
    const own = given.map((g) => ({ who: g.who, text: describeAnswer(g.a) }))
    const texts = [...new Set(own.map((o) => o.text))]
    let text = texts.join('; ')
    const picked = given.flatMap((g) => ('picked' in g.a ? g.a.picked : []))
    if (picked.length) text = [...new Set(picked)].join(', ')
    const numbers = given.flatMap((g) => ('value' in g.a ? [{ min: g.a.value, max: g.a.value, unit: g.a.unit }] : 'min' in g.a ? [g.a] : []))
    if (numbers.length) {
      const unit = numbers[0].unit
      const same = numbers.map((n) => [convert(n.min, n.unit, unit), convert(n.max, n.unit, unit)])
      if (same.every(([lo, hi]) => lo != null && hi != null)) {
        text = describeAnswer({ min: Math.min(...same.map((s) => s[0]!)), max: Math.max(...same.map((s) => s[1]!)), unit })
      }
    }
    return { key, label, text, by: texts.length > 1 ? own : [] }
  })
}

// ---- Editing templates -----------------------------------------------------

/** Why a template can't be saved, or null. */
export function templateProblem(t: NoteTemplate): string | null {
  if (!t.name.trim()) return 'Give the template a name.'
  if (!t.prompts.length) return 'Add at least one prompt.'
  if (t.prompts.length > 60) return 'A template can have 60 prompts at most.'
  for (const p of t.prompts) {
    if (!p.label.trim()) return 'Every prompt needs a name.'
    if ((p.type === 'choice' || p.type === 'choices') && !p.options?.length) return `"${p.label}" needs some choices.`
    if (p.depth && !p.units?.every((u) => METRES[u])) return `"${p.label}" is a depth, so its units must be lengths, such as m and ft.`
  }
  const names = t.prompts.map((p) => p.label.trim().toLowerCase())
  const twice = t.prompts.find((_, i) => names.indexOf(names[i]) !== i)
  return twice ? `There are two prompts called "${twice.label}".` : null
}

/** Only what a prompt's type uses, tidied for saving. */
export function cleanPrompt(p: Prompt): Prompt {
  const list = (v: string[] | undefined) => [...new Set((v ?? []).map((s) => s.trim()).filter(Boolean))]
  return {
    key: p.key,
    label: p.label.trim(),
    type: p.type,
    ...(p.type === 'choice' || p.type === 'choices' ? { options: list(p.options) } : {}),
    ...(p.type === 'number' || p.type === 'range' ? { units: list(p.units) } : {}),
    ...(p.hint?.trim() ? { hint: p.hint.trim() } : {}),
    ...(p.type === 'range' && p.depth ? { depth: true } : {}),
  }
}
