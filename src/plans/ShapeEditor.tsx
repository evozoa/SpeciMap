/**
 * Draw lines and areas on a map, or load them from a file. Click to add
 * points; drag a point to move it, or a faint one to add a bend there.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, Polygon, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { OSM_ATTRIBUTION, TILE_URL } from '../map/LocationPicker'
import { findPlace } from './api'
import { describeShape, parseShapes, pointsOf, shapeFrom, simplify, type Footprint, type Position, type Shape } from './geo'
import { latLngs, toBounds } from './ShapeMap'

/** Shapes with more points than this come from files: shown, not dragged. */
const MAX_HANDLES = 150

const dot = (cls: string, size: number) =>
  L.divIcon({ className: '', iconSize: [size, size], html: `<div style="width:${size}px;height:${size}px" class="rounded-full border-2 border-teal-700 ${cls}"></div>` })
const CORNER = dot('bg-white', 14)
const BEND = dot('bg-white opacity-50', 11)

const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180
const position = (p: L.LatLng): Position => [+wrap(p.lng).toFixed(6), +p.lat.toFixed(6)]

function Clicks({ onPoint }: { onPoint: ((p: Position) => void) | null }) {
  const map = useMapEvents({ click: (e) => onPoint?.(position(e.latlng)) })
  useEffect(() => {
    map.getContainer().style.cursor = onPoint ? 'crosshair' : ''
  }, [map, onPoint])
  return null
}

function GoTo({ bounds }: { bounds: [[number, number], [number, number]] | null }) {
  const map = useMap()
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 })
  }, [map, bounds])
  return null
}

function Handles({ shape, onChange }: { shape: Shape; onChange: (s: Shape) => void }) {
  const all = pointsOf(shape)
  const corners = shape.type === 'Polygon' ? all.slice(0, -1) : all
  const set = (pts: Position[]) => onChange(shapeFrom(shape.type, pts))
  const dragged = (f: (p: Position) => void) => ({ dragend: (e: L.DragEndEvent) => f(position((e.target as L.Marker).getLatLng())) })
  const least = shape.type === 'Polygon' ? 3 : 2
  return (
    <>
      {corners.map((p, i) => (
        <Marker
          key={`c${i}:${p}`}
          position={[p[1], p[0]]}
          icon={CORNER}
          draggable
          title="Drag to move. Right-click to remove."
          eventHandlers={{
            ...dragged((q) => set(corners.map((c, j) => (j === i ? q : c)))),
            contextmenu: () => corners.length > least && set(corners.filter((_, j) => j !== i)),
          }}
        />
      ))}
      {all.slice(1).map((p, i) => (
        <Marker
          key={`b${i}:${p}:${all[i]}`}
          position={[(p[1] + all[i][1]) / 2, (p[0] + all[i][0]) / 2]}
          icon={BEND}
          draggable
          title="Drag to add a bend"
          eventHandlers={dragged((q) => set([...corners.slice(0, i + 1), q, ...corners.slice(i + 1)]))}
        />
      ))}
    </>
  )
}

export default function ShapeEditor({
  value,
  onChange,
  start,
}: {
  value: Footprint
  onChange: (next: Footprint) => void
  /** Where to open the map when nothing is drawn yet. */
  start: { lat: number; lng: number } | null
}) {
  const [drawing, setDrawing] = useState<{ type: Shape['type']; points: Position[] } | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [goTo, setGoTo] = useState<[[number, number], [number, number]] | null>(() => (value.length ? toBounds(value) : null))
  const [place, setPlace] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const add = useMemo(
    () => (drawing ? (p: Position) => setDrawing((d) => d && { ...d, points: [...d.points, p] }) : null),
    // Only whether something is being drawn matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [!!drawing],
  )
  const enough = !!drawing && drawing.points.length >= (drawing.type === 'Polygon' ? 3 : 2)

  function begin(type: Shape['type']) {
    setNote(null)
    setSelected(null)
    setDrawing({ type, points: [] })
  }
  function finish() {
    if (!drawing || !enough) return
    onChange([...value, shapeFrom(drawing.type, drawing.points)])
    setSelected(value.length)
    setDrawing(null)
  }
  async function load(f: File | undefined) {
    if (!f) return
    setNote(null)
    try {
      const { footprint, movedM } = simplify(parseShapes(await f.text()))
      const next = [...value, ...footprint]
      onChange(next)
      setSelected(null)
      setGoTo(toBounds(next))
      setNote(`Added ${footprint.length} shape${footprint.length === 1 ? '' : 's'}${movedM ? `, simplified to within ${movedM} m of the original` : ''}.`)
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e))
    }
  }
  async function search() {
    if (!place.trim()) return
    setNote(null)
    try {
      const b = await findPlace(place.trim())
      if (b) setGoTo([[b.south, b.west], [b.north, b.east]])
      else setNote('Place not found.')
    } catch (e) {
      setNote(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : 'Place search needs an internet connection.')
    }
  }

  const button = 'rounded bg-white px-3 py-2 font-semibold ring-1 ring-inset ring-slate-300 disabled:opacity-50'
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <input
          value={place}
          onChange={(e) => setPlace(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            void search()
          }}
          placeholder="Go to a town, road or lake"
          className="min-w-0 flex-1 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500"
        />
        <button type="button" onClick={() => void search()} className={button}>
          Find
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {drawing ? (
          <>
            <button type="button" disabled={!enough} onClick={finish} className="rounded bg-teal-700 px-3 py-2 font-semibold text-white disabled:opacity-50">
              Finish {drawing.type === 'Polygon' ? 'area' : 'line'}
            </button>
            <button type="button" disabled={!drawing.points.length} onClick={() => setDrawing({ ...drawing, points: drawing.points.slice(0, -1) })} className={button}>
              Undo point
            </button>
            <button type="button" onClick={() => setDrawing(null)} className={button}>
              Cancel
            </button>
            <span className="text-slate-600">
              {drawing.type === 'Polygon' ? 'Click around the edge of the area.' : 'Click along the route.'}
            </span>
          </>
        ) : (
          <>
            <button type="button" onClick={() => begin('LineString')} className={button}>
              Draw a line
            </button>
            <button type="button" onClick={() => begin('Polygon')} className={button}>
              Draw an area
            </button>
            <button type="button" onClick={() => file.current?.click()} className={button}>
              Load a file
            </button>
            <span className="text-xs text-slate-600">GPX, KML or GeoJSON</span>
            <input
              ref={file}
              type="file"
              accept=".gpx,.kml,.geojson,.json"
              className="hidden"
              onChange={(e) => {
                void load(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </>
        )}
      </div>
      {note && <p className="text-amber-800">{note}</p>}
      <div className="h-[60vh] min-h-72 overflow-hidden rounded-lg ring-1 ring-slate-300">
        <MapContainer center={start ? [start.lat, start.lng] : [39, -96]} zoom={start ? 11 : 4} doubleClickZoom={!drawing} className="h-full w-full">
          <TileLayer url={TILE_URL} attribution={OSM_ATTRIBUTION} />
          <GoTo bounds={goTo} />
          <Clicks onPoint={add} />
          {value.map((s, i) => {
            const options = { color: i === selected ? '#c2410c' : '#0f766e', weight: s.type === 'Polygon' ? 3 : 5 }
            const props = { positions: latLngs(pointsOf(s)), pathOptions: options, interactive: !drawing, eventHandlers: { click: () => setSelected(i) } }
            return s.type === 'Polygon' ? <Polygon key={`${i}${!!drawing}`} {...props} /> : <Polyline key={`${i}${!!drawing}`} {...props} />
          })}
          {!drawing && selected != null && value[selected] && pointsOf(value[selected]).length <= MAX_HANDLES && (
            <Handles shape={value[selected]} onChange={(s) => onChange(value.map((v, i) => (i === selected ? s : v)))} />
          )}
          {drawing && (
            <>
              <Polyline positions={latLngs(drawing.points)} interactive={false} pathOptions={{ color: '#c2410c', weight: 4, dashArray: '6 6' }} />
              {drawing.points.map((p, i) => (
                <Marker key={i} position={[p[1], p[0]]} icon={CORNER} interactive={false} />
              ))}
            </>
          )}
        </MapContainer>
      </div>
      <ul className="flex flex-col">
        {value.map((s, i) => (
          <li key={i} className="flex items-center justify-between gap-2 border-t border-slate-200 py-2 first:border-0">
            <button
              type="button"
              onClick={() => {
                setSelected(i)
                setGoTo(toBounds([s]))
              }}
              className={i === selected ? 'font-semibold text-orange-700' : 'text-teal-700 underline'}
            >
              {describeShape(s)}
            </button>
            <button
              type="button"
              onClick={() => {
                onChange(value.filter((_, j) => j !== i))
                setSelected(null)
              }}
              className="text-slate-600 underline"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
