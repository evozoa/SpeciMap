/**
 * Field notes on an event (offline, uploaded with it), and the user's own
 * templates (made online, kept on the phone).
 */
import { db as defaultDb, type LocalEvent, type SpeciMapDB } from '../db/schema'
import { updateEvent } from '../events/store'
import { supabase } from '../lib/supabase'
import type { Answer, NoteSheet, NoteTemplate } from './model'
import { STARTERS } from './starters'

async function change(eventId: string, f: (sheets: NoteSheet[]) => NoteSheet[], db: SpeciMapDB) {
  await db.transaction('rw', db.events, async () => {
    const e = await db.events.get(eventId)
    if (e) await updateEvent(eventId, { fieldData: f(e.fieldData ?? []) }, db)
  })
}

export async function addSheet(eventId: string, t: NoteTemplate, db: SpeciMapDB = defaultDb) {
  const sheet: NoteSheet = { id: crypto.randomUUID(), template: t.id, name: t.name, prompts: t.prompts, answers: {} }
  await change(eventId, (s) => [...s, sheet], db)
}

export async function removeSheet(eventId: string, sheetId: string, db: SpeciMapDB = defaultDb) {
  await change(eventId, (s) => s.filter((x) => x.id !== sheetId), db)
}

/** null clears the answer. */
export async function setAnswer(eventId: string, sheetId: string, key: string, answer: Answer | null, db: SpeciMapDB = defaultDb) {
  await change(
    eventId,
    (sheets) =>
      sheets.map((s) => {
        if (s.id !== sheetId) return s
        const { [key]: _old, ...rest } = s.answers
        return { ...s, answers: answer ? { ...rest, [key]: answer } : rest }
      }),
    db,
  )
  if (answer && 'unit' in answer) {
    const units = await lastUnits(db)
    if (units[key] !== answer.unit) await db.meta.put({ key: 'lastUnits', value: { ...units, [key]: answer.unit } })
  }
}

/** The unit last used for each prompt, so feet stay feet. */
export async function lastUnits(db: SpeciMapDB = defaultDb): Promise<Record<string, string>> {
  return ((await db.meta.get('lastUnits'))?.value as Record<string, string> | undefined) ?? {}
}

export interface TemplateGroup {
  title: string
  templates: NoteTemplate[]
}

/**
 * Templates to offer for an event, most likely first: its plan's, those
 * teammates are using on the same shared event, the user's own, the starters.
 */
export async function templatesFor(e: LocalEvent, userId: string | undefined, db: SpeciMapDB = defaultDb): Promise<TemplateGroup[]> {
  const parent = e.parentEventId
  const planId = parent ? ((await db.events.get(parent))?.planId ?? (await db.outings.get(parent))?.planId) : undefined
  const plan = planId ? ((await db.plans.get(planId))?.templates ?? []) : []
  const team = parent
    ? (await db.events.filter((x) => x.parentEventId === parent && x.createdBy !== userId).toArray()).flatMap((x) =>
        (x.fieldData ?? []).map((s) => ({ id: s.template, name: s.name, prompts: s.prompts })),
      )
    : []
  const own = (await db.templates.toArray()).sort((a, b) => a.name.localeCompare(b.name))
  const seen = new Set<string>()
  const once = (list: NoteTemplate[]) => list.filter((t) => !seen.has(t.id) && !!seen.add(t.id))
  return [
    { title: 'For this planned event', templates: once(plan) },
    { title: 'Used by your team', templates: once(team) },
    { title: 'Yours', templates: once(own) },
    { title: 'Starters', templates: once(STARTERS) },
  ].filter((g) => g.templates.length)
}

// ---- The user's own templates ----------------------------------------------

export async function pullTemplates(): Promise<void> {
  const { data, error } = await supabase.from('note_templates').select('id, name, prompts').order('id').limit(1000)
  if (error) throw new Error(error.message)
  await defaultDb.transaction('rw', defaultDb.templates, async () => {
    await defaultDb.templates.clear()
    await defaultDb.templates.bulkPut((data ?? []) as NoteTemplate[])
  })
}

export async function saveTemplate(t: NoteTemplate, userId: string): Promise<void> {
  const { error } = await supabase
    .from('note_templates')
    .upsert({ id: t.id, name: t.name.trim(), prompts: t.prompts, created_by: userId, updated_at: new Date().toISOString() }, { onConflict: 'id' })
  if (error) throw new Error(error.message)
  await defaultDb.templates.put({ ...t, name: t.name.trim() })
}

export async function deleteTemplate(id: string): Promise<void> {
  const { error } = await supabase.from('note_templates').delete().eq('id', id)
  if (error) throw new Error(error.message)
  await defaultDb.templates.delete(id)
}
