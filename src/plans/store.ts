/**
 * Events planned in advance. Scanning a tag inside a plan's area and dates
 * prompts the user to start its visit, or join the one a teammate started.
 * Works offline from the plans last synced to this phone.
 */
import { db as defaultDb, type LocalEvent, type LocalPlan, type SpeciMapDB } from '../db/schema'
import { APP_ORIGIN } from '../lib/supabase'
import { setActiveOuting } from '../outings/store'
import { distanceM, type Point } from './geo'

const HOUR = 3_600_000

/** A local calendar date, YYYY-MM-DD. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const noon = (day: string) => new Date(`${day}T12:00:00`)

export function describeDates(p: Pick<LocalPlan, 'startsOn' | 'endsOn' | 'perDay'>): string {
  const f = (d: string) => noon(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  if (p.startsOn === p.endsOn) return f(p.startsOn)
  return `${f(p.startsOn)} to ${f(p.endsOn)}${p.perDay ? ', any day' : ''}`
}

/** Plans not over yet, soonest first. */
export function currentPlans(plans: LocalPlan[], now = new Date()): LocalPlan[] {
  const today = localDate(now)
  return plans.filter((p) => p.endsOn >= today).sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.title.localeCompare(b.title))
}

/**
 * The day that names a visit happening now. Daily visits that run past
 * midnight keep the day they began.
 */
export function visitDay(p: LocalPlan, events: LocalEvent[], now = new Date()): string {
  if (!p.perDay) return p.startsOn
  const open = events
    .filter((e) => e.planId === p.id && !e.eventEnd && now.getTime() - Date.parse(e.eventDate) < 16 * HOUR)
    .sort((a, b) => b.eventDate.localeCompare(a.eventDate))[0]
  return open ? open.id.slice(-10) : localDate(now)
}

/** The same on every phone, so teammates who start it offline get one event. */
export const visitId = (planId: string, day: string) => `${planId}_${day}`

export interface PlanMatch {
  plan: LocalPlan
  day: string
  id: string
  /** Metres from the surveyed shape. */
  distance: number
}

/** A poor fix widens the search, but only this far. */
const MAX_GPS_ALLOWANCE_M = 100

/** Plans whose area and dates include here and now, nearest first. */
export function matchPlans(
  plans: LocalPlan[],
  events: LocalEvent[],
  answered: string[],
  at: Point & { accuracyM: number },
  now = new Date(),
): PlanMatch[] {
  const ended = new Set(events.filter((e) => e.eventEnd).map((e) => e.id))
  const today = localDate(now)
  return plans
    .flatMap((plan) => {
      const day = visitDay(plan, events, now)
      const id = visitId(plan.id, day)
      const dated = (today >= plan.startsOn && today <= plan.endsOn) || (plan.perDay && day !== today)
      if (!dated || ended.has(id) || answered.includes(id)) return []
      const distance = Math.max(0, distanceM(plan.footprint, at) - (plan.surveyWidthM ?? 0) / 2)
      return distance <= plan.promptM + Math.min(at.accuracyM, MAX_GPS_ALLOWANCE_M) ? [{ plan, day, id, distance }] : []
    })
    .sort((a, b) => a.distance - b.distance || a.plan.title.localeCompare(b.plan.title))
}

/** Start a plan's visit on this phone, or join it if a teammate has. */
export async function startVisit(plan: LocalPlan, day: string, db: SpeciMapDB = defaultDb, now = new Date()): Promise<string> {
  const id = visitId(plan.id, day)
  const until = plan.perDay ? now.getTime() + 12 * HOUR : new Date(`${plan.endsOn}T23:59:59`).getTime()
  await db.transaction('rw', db.events, db.outings, db.meta, async () => {
    const have = await db.outings.get(id)
    if (!have || have.status === 'failed' || have.status === 'asking') {
      await db.outings.put({
        id,
        status: 'starting',
        planId: plan.id,
        visit: day,
        code: '',
        nearby: plan.nearby,
        radiusM: plan.promptM,
        joinUntil: new Date(Math.max(until, now.getTime() + HOUR)).toISOString(),
        title: plan.title,
        at: now.toISOString(),
        error: null,
      })
    }
    await setActiveOuting(id, db)
  })
  return id
}

export const planLink = (p: Pick<LocalPlan, 'id' | 'code'>) => `${APP_ORIGIN}/plan/${p.id}/join#${p.code}`
