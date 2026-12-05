/** Server calls for outings (permissions: supabase/migrations/20261202000003_outings.sql). */
import { db } from '../db/schema'
import { supabase } from '../lib/supabase'
import { clearActiveOuting, getActiveOuting } from './store'
import type { OutingTransport, RemotePerson, RemoteSettings } from './sync'

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data
}

export const outingTransport: OutingTransport = {
  join: async (id, code) => check(await supabase.rpc('join_outing', { p_event: id, p_code: code })),
  ask: async (id, sheet) => check(await supabase.rpc('request_outing', { p_event: id, ...(sheet ? { p_sheet: sheet } : {}) })),
  startVisit: async (o) =>
    check(await supabase.rpc('start_visit', { p_plan: o.planId, p_visit: o.visit, p_started: o.at, p_until: o.until })),
  people: async () => (check(await supabase.rpc('my_outing_people')) ?? []) as RemotePerson[],
  settings: async () =>
    (check(await supabase.from('outing_settings').select('event_id, code, nearby, radius_m, join_until')) ?? []) as RemoteSettings[],
}

export async function leaveOuting(id: string) {
  check(await supabase.rpc('leave_outing', { p_event: id }))
  if ((await getActiveOuting())?.id === id) await clearActiveOuting()
  await db.outings.update(id, { status: 'failed', error: 'You left this event.' })
}

export interface SheetInfo {
  state: 'free' | 'other' | 'readable' | 'requested' | 'join' | 'closed'
  /** For 'free': who printed it, if someone else did. */
  printed_by?: string
  /** The rest only for 'join' and 'requested'. */
  event_id?: string
  holder?: string
  owner?: string
  started?: string
}

/** Whose a scanned field sheet is, and whether its shared event can be joined. */
export async function sheetInfo(tagId: string): Promise<SheetInfo> {
  return check(await supabase.rpc('sheet_info', { p_tag: tagId })) as SheetInfo
}

export interface NearbyOuting {
  event_id: string
  title: string
  owner: string
  started: string
  within_m: number
  people: number
  joined: boolean
}

export async function nearbyOutings(lat: number, lng: number): Promise<NearbyOuting[]> {
  return check(await supabase.rpc('nearby_outings', { p_lat: lat, p_lng: lng })) ?? []
}

export async function answerRequest(eventId: string, userId: string, accept: boolean) {
  check(await supabase.rpc('answer_outing_request', { p_event: eventId, p_user: userId, p_accept: accept }))
}

export async function removePerson(eventId: string, userId: string) {
  check(await supabase.rpc('remove_outing_member', { p_event: eventId, p_user: userId }))
}

export async function saveSettings(id: string, s: { nearby: boolean; radiusM: number; joinUntil: string }) {
  const rows = check(
    await supabase
      .from('outing_settings')
      .update({ nearby: s.nearby, radius_m: s.radiusM, join_until: s.joinUntil })
      .eq('event_id', id)
      .select('event_id'),
  )
  if (!rows?.length) throw new Error('This event has not uploaded yet. Try again in a moment.')
  await db.outings.update(id, s)
}
