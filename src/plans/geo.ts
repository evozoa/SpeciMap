/** Shapes of planned events: distances, sizes, file import and WKT. Pure functions. */

/** [longitude, latitude], as in GeoJSON. */
export type Position = [number, number]
export type Shape = { type: 'LineString'; coordinates: Position[] } | { type: 'Polygon'; coordinates: [Position[]] }
export type Footprint = Shape[]
export interface Point {
  lat: number
  lng: number
}

/** The server's limit is 5000 points; fewer keeps phones quick. */
export const MAX_POINTS = 2000

const R = 6378137
const rad = Math.PI / 180
const mercator = ([lng, lat]: Position): Position => [R * lng * rad, R * Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2))]
const unproject = ([x, y]: Position): Position => [x / R / rad, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / rad]

/** A shape's points; a polygon's first is repeated at the end. */
export const pointsOf = (s: Shape): Position[] => (s.type === 'Polygon' ? s.coordinates[0] : s.coordinates)

export function shapeFrom(type: Shape['type'], points: Position[]): Shape {
  if (type === 'LineString') return { type, coordinates: points }
  const a = points[0]
  const z = points[points.length - 1]
  return { type, coordinates: [a[0] === z[0] && a[1] === z[1] ? points : [...points, a]] }
}

/** The nearest point of a footprint (the point itself if inside), and its distance in metres. */
export function nearest(fp: Footprint, at: Point): { m: number; point: Position } {
  const k = Math.cos(at.lat * rad)
  const [px, py] = mercator([at.lng, at.lat])
  let m = Infinity
  let point: Position = [at.lng, at.lat]
  for (const s of fp) {
    let inside = false
    const pts = pointsOf(s).map(mercator)
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = [pts[i - 1][0] - px, pts[i - 1][1] - py]
      const [bx, by] = [pts[i][0] - px, pts[i][1] - py]
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / len2))
      const [qx, qy] = [ax + t * (bx - ax), ay + t * (by - ay)]
      const d = Math.hypot(qx, qy) * k
      if (d < m) {
        m = d
        point = unproject([px + qx, py + qy])
      }
      if (ay > 0 !== by > 0 && 0 < ax + ((bx - ax) * (0 - ay)) / (by - ay)) inside = !inside
    }
    if (s.type === 'Polygon' && inside) return { m: 0, point: [at.lng, at.lat] }
  }
  return { m, point }
}

export const distanceM = (fp: Footprint, at: Point): number => nearest(fp, at).m

function metres(a: Position, b: Position): number {
  const h = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface Bounds {
  west: number
  south: number
  east: number
  north: number
}

export function boundsOf(fp: Footprint): Bounds {
  const b = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity }
  for (const [lng, lat] of fp.flatMap(pointsOf)) {
    b.west = Math.min(b.west, lng)
    b.east = Math.max(b.east, lng)
    b.south = Math.min(b.south, lat)
    b.north = Math.max(b.north, lat)
  }
  return b
}

/** A point on the shape near its middle, and the radius around it that holds all of it. */
export function pointRadius(fp: Footprint): { lat: number; lng: number; radiusM: number } {
  const b = boundsOf(fp)
  const [lng, lat] = nearest(fp, { lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 }).point
  return { lat, lng, radiusM: Math.ceil(Math.max(...fp.flatMap(pointsOf).map((p) => metres([lng, lat], p)))) }
}

export function lengthM(points: Position[]): number {
  return points.slice(1).reduce((n, p, i) => n + metres(points[i], p), 0)
}

export function areaM2(ring: Position[]): number {
  const lat0 = ring.reduce((n, p) => n + p[1], 0) / ring.length
  const k = Math.cos(lat0 * rad) ** 2
  const pts = ring.map(mercator)
  let sum = 0
  for (let i = 1; i < pts.length; i++) {
    sum += (pts[i - 1][0] - pts[0][0]) * (pts[i][1] - pts[0][1]) - (pts[i][0] - pts[0][0]) * (pts[i - 1][1] - pts[0][1])
  }
  return (Math.abs(sum) / 2) * k
}

export function describeShape(s: Shape): string {
  const n = (v: number) => v.toLocaleString(undefined, { maximumSignificantDigits: 3 })
  if (s.type === 'LineString') {
    const m = lengthM(s.coordinates)
    return `Line, ${m < 1000 ? `${n(m)} m` : `${n(m / 1000)} km`}`
  }
  const a = areaM2(s.coordinates[0])
  return `Area, ${a < 10_000 ? `${n(a)} m²` : a < 1e6 ? `${n(a / 10_000)} ha` : `${n(a / 1e6)} km²`}`
}

/** dwc:footprintWKT */
export function toWkt(fp: Footprint): string {
  const list = (pts: Position[]) => `(${pts.map(([x, y]) => `${+x.toFixed(6)} ${+y.toFixed(6)}`).join(', ')})`
  const body = (s: Shape) => (s.type === 'Polygon' ? `(${list(s.coordinates[0])})` : list(s.coordinates))
  const name = (s: Shape) => s.type.toUpperCase()
  if (fp.length === 1) return `${name(fp[0])} ${body(fp[0])}`
  if (fp.every((s) => s.type === fp[0].type)) return `MULTI${name(fp[0])} (${fp.map(body).join(', ')})`
  return `GEOMETRYCOLLECTION (${fp.map((s) => `${name(s)} ${body(s)}`).join(', ')})`
}

/** Drop points that move the line less than `tolM` (Douglas-Peucker). */
function thin(points: Position[], tolM: number): Position[] {
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let far = 0
    let at = -1
    const chord: Footprint = [{ type: 'LineString', coordinates: [points[a], points[b]] }]
    for (let i = a + 1; i < b; i++) {
      const d = distanceM(chord, { lng: points[i][0], lat: points[i][1] })
      if (d > far) [far, at] = [d, i]
    }
    if (at > 0 && far > tolM) {
      keep[at] = 1
      stack.push([a, at], [at, b])
    }
  }
  return points.filter((_, i) => keep[i])
}

/** Thin an imported shape to MAX_POINTS; `movedM` is the most any part moved. */
export function simplify(fp: Footprint): { footprint: Footprint; movedM: number } {
  const size = (f: Footprint) => f.reduce((n, s) => n + pointsOf(s).length, 0)
  let out = fp
  let tol = 0
  while (size(out) > MAX_POINTS && tol < 10_000) {
    tol = tol ? tol * 2 : 1
    out = fp.map((s) => {
      const pts = pointsOf(s)
      if (s.type === 'LineString') return shapeFrom(s.type, thin(pts, tol))
      // A ring starts where it ends: thin its two halves.
      const half = Math.floor(pts.length / 2)
      const ring = [...thin(pts.slice(0, half + 1), tol), ...thin(pts.slice(half), tol).slice(1)]
      return ring.length >= 4 ? shapeFrom(s.type, ring) : s
    })
  }
  return { footprint: out, movedM: tol }
}

// ---- Files -----------------------------------------------------------------

type Geo = { type?: string; coordinates?: unknown; geometry?: Geo | null; geometries?: Geo[]; features?: Geo[] }

function fromGeoJson(g: Geo | null | undefined): Footprint {
  const line = (c: unknown): Shape => shapeFrom('LineString', c as Position[])
  const poly = (c: unknown): Shape => shapeFrom('Polygon', (c as Position[][])[0])
  switch (g?.type) {
    case 'FeatureCollection':
      return (g.features ?? []).flatMap(fromGeoJson)
    case 'Feature':
      return fromGeoJson(g.geometry)
    case 'GeometryCollection':
      return (g.geometries ?? []).flatMap(fromGeoJson)
    case 'LineString':
      return [line(g.coordinates)]
    case 'MultiLineString':
      return (g.coordinates as unknown[]).map(line)
    case 'Polygon':
      return [poly(g.coordinates)]
    case 'MultiPolygon':
      return (g.coordinates as unknown[]).map(poly)
    default:
      return []
  }
}

/** The contents of each <tag>, whatever its namespace prefix. */
const blocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'gi'))].map((m) => m[1])

function fromKml(xml: string): Footprint {
  const coords = (s: string): Position[] =>
    (blocks(s, 'coordinates')[0] ?? '').trim().split(/\s+/).filter(Boolean).map((c) => c.split(',').slice(0, 2).map(Number) as Position)
  return [
    ...blocks(xml, 'LineString').map((b) => shapeFrom('LineString', coords(b))),
    ...blocks(xml, 'Polygon').map((b) => shapeFrom('Polygon', coords(blocks(b, 'outerBoundaryIs')[0] ?? b))),
  ]
}

function fromGpx(xml: string): Footprint {
  const points = (s: string, tag: string): Position[] =>
    [...s.matchAll(new RegExp(`<(?:\\w+:)?${tag}\\s([^>]*)>`, 'gi'))].map((m) => [
      Number(/lon\s*=\s*["']([^"']+)/.exec(m[1])?.[1]),
      Number(/lat\s*=\s*["']([^"']+)/.exec(m[1])?.[1]),
    ])
  return [...blocks(xml, 'trkseg').map((b) => points(b, 'trkpt')), ...blocks(xml, 'rte').map((b) => points(b, 'rtept'))]
    .filter((p) => p.length > 1)
    .map((p) => shapeFrom('LineString', p))
}

/** Lines and areas from a GeoJSON, KML or GPX file. Points and holes are ignored. */
export function parseShapes(text: string): Footprint {
  let found: Footprint
  if (/^\s*[{[]/.test(text)) {
    try {
      found = fromGeoJson(JSON.parse(text) as Geo)
    } catch {
      throw new Error('This file is damaged or is not GeoJSON, KML or GPX.')
    }
  } else if (/<(?:\w+:)?gpx[\s>]/i.test(text)) found = fromGpx(text)
  else if (/<(?:\w+:)?kml[\s>]/i.test(text)) found = fromKml(text)
  else throw new Error('Choose a GeoJSON, KML or GPX file.')
  const out: Footprint = []
  for (const s of found) {
    const pts = pointsOf(s).map(([lng, lat]) => [lng, lat] as Position)
    if (!pts.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 85)) {
      throw new Error('This file does not use latitude and longitude (WGS 84). Export it again in that form.')
    }
    const same = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1])
    if (same.length >= (s.type === 'Polygon' ? 4 : 2)) out.push(shapeFrom(s.type, same))
  }
  if (!out.length) throw new Error('There are no lines or areas in this file.')
  if (out.length > 100) throw new Error(`This file has ${out.length} shapes; the most is 100.`)
  return out
}
