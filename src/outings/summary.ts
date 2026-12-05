/** When and where a shared event really happened, from everyone's records. Pure. */
import type { LocalEvent, LocalRecord } from '../db/schema'
import { boundsOf, distanceM, type Footprint, type Position } from '../plans/geo'

export interface Extent {
  from: string
  to: string
  places: number
  /** Corner-to-corner distance across all positions, metres. */
  acrossM: number
  /** Positions outside the planned shape (beyond its width and GPS error); null without one. */
  outside: number | null
}

export function teamExtent(parent: LocalEvent | null | undefined, notes: LocalEvent[], captures: LocalRecord[]): Extent | null {
  const done = captures.filter((c) => c.status !== 'draft')
  const times = [...notes.flatMap((e) => [e.eventDate, ...(e.eventEnd ? [e.eventEnd] : [])]), ...done.map((c) => c.capturedAt)].sort()
  if (!times.length) return null
  // Once there are specimens, they say where work was done best.
  const spots = done.length
    ? done.map((c) => ({ lat: c.lat, lng: c.lng, accuracyM: c.gpsAccuracyM ?? 0 }))
    : notes.flatMap((e) =>
        e.decimalLatitude != null && e.decimalLongitude != null ? [{ lat: e.decimalLatitude, lng: e.decimalLongitude, accuracyM: e.coordinateUncertaintyInMeters ?? 0 }] : [],
      )
  let acrossM = 0
  if (spots.length > 1) {
    const b = boundsOf([{ type: 'LineString', coordinates: spots.map((s): Position => [s.lng, s.lat]) }])
    const corner: Footprint = [{ type: 'LineString', coordinates: [[b.west, b.south], [b.west, b.south]] }]
    acrossM = distanceM(corner, { lat: b.north, lng: b.east })
  }
  const shape = parent?.footprint
  return {
    from: times[0],
    to: times[times.length - 1],
    places: spots.length,
    acrossM,
    outside: shape ? spots.filter((s) => distanceM(shape, s) > (parent.surveyWidthM ?? 0) / 2 + Math.max(10, Math.min(100, s.accuracyM))).length : null,
  }
}
