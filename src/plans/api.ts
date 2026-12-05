/** Server calls for plans (permissions: supabase/migrations/20261203000001_plans.sql). */
import { db, type LocalPlan } from '../db/schema'
import { supabase } from '../lib/supabase'
import type { Footprint } from './geo'

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data
}

const FIELDS = {
  title: 'title',
  startsOn: 'starts_on',
  endsOn: 'ends_on',
  perDay: 'per_day',
  footprint: 'footprint',
  decimalLatitude: 'decimal_latitude',
  decimalLongitude: 'decimal_longitude',
  coordinateUncertaintyInMeters: 'coordinate_uncertainty_in_meters',
  surveyWidthM: 'survey_width_m',
  promptM: 'prompt_m',
  nearby: 'nearby',
  locality: 'locality',
  waterBody: 'water_body',
  county: 'county',
  stateProvince: 'state_province',
  countryCode: 'country_code',
  habitat: 'habitat',
  samplingProtocol: 'sampling_protocol',
  eventRemarks: 'event_remarks',
  templates: 'templates',
} as const satisfies Partial<Record<keyof LocalPlan, string>>

const TEXT = new Set(['locality', 'waterBody', 'county', 'stateProvince', 'countryCode', 'habitat', 'samplingProtocol', 'eventRemarks'])

export type PlanInput = Omit<LocalPlan, 'createdBy' | 'code'>

function row(p: PlanInput): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(FIELDS).map(([k, col]) => {
      const v = p[k as keyof PlanInput]
      return [col, typeof v === 'string' ? v.trim() || null : v]
    }),
  )
}

function fromRow(r: Record<string, unknown>): LocalPlan {
  const p: Record<string, unknown> = { id: r.id, createdBy: r.created_by, code: r.code }
  for (const [k, col] of Object.entries(FIELDS)) p[k] = TEXT.has(k) ? (r[col] ?? '') : r[col]
  return p as unknown as LocalPlan & { footprint: Footprint }
}

const PAGE = 200

/** Replace this phone's plans with those the user is on. */
export async function pullPlans(): Promise<void> {
  const all: LocalPlan[] = []
  for (let from = 0; ; from += PAGE) {
    const rows = check(await supabase.from('event_plans').select('*').order('id').range(from, from + PAGE - 1)) ?? []
    all.push(...(rows as Record<string, unknown>[]).map(fromRow))
    if (rows.length < PAGE) break
  }
  await db.transaction('rw', db.plans, async () => {
    await db.plans.clear()
    await db.plans.bulkPut(all)
  })
}

export async function savePlan(p: PlanInput, userId: string, isNew: boolean): Promise<void> {
  const values = { ...row(p), updated_at: new Date().toISOString() }
  if (isNew) {
    const code = crypto.randomUUID().replace(/-/g, '')
    const { error } = await supabase.from('event_plans').insert({ ...values, id: p.id, created_by: userId, code })
    // Pressing Save again after a lost reply: it is already there.
    if (error && error.code !== '23505') throw new Error(error.message)
  }
  const saved = check(await supabase.from('event_plans').update(values).eq('id', p.id).select('*'))
  if (!saved?.length) throw new Error('Only the person who made this plan can change it.')
  await db.plans.put(fromRow(saved[0] as Record<string, unknown>))
}

export async function deletePlan(id: string) {
  check(await supabase.from('event_plans').delete().eq('id', id))
  await db.plans.delete(id)
}

export async function joinPlan(id: string, code: string): Promise<'member' | 'not_found' | 'bad_code'> {
  const res = check(await supabase.rpc('join_plan', { p_plan: id, p_code: code })) as 'member' | 'not_found' | 'bad_code'
  if (res === 'member') await pullPlans()
  return res
}

export interface PlanPerson {
  user_id: string
  name: string
  owner: boolean
}

export async function planPeople(id: string): Promise<PlanPerson[]> {
  return check(await supabase.rpc('plan_people', { p_plan: id })) ?? []
}

export async function removeFromPlan(id: string, userId: string) {
  check(await supabase.rpc('remove_plan_member', { p_plan: id, p_user: userId }))
  await pullPlans()
}

/** Find a place by name, to move the map there (OpenStreetMap's Nominatim). */
export async function findPlace(q: string): Promise<{ west: number; south: number; east: number; north: number } | null> {
  const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`)
  if (!res.ok) throw new Error('Place search is not available right now.')
  const [hit] = (await res.json()) as { boundingbox: [string, string, string, string] }[]
  if (!hit) return null
  const [south, north, west, east] = hit.boundingbox.map(Number)
  return { west, south, east, north }
}
