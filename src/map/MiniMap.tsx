import { boundsOf, pointsOf, type Footprint, type Position } from '../plans/geo'
import { TILE_URL } from './LocationPicker'

const SIZE = 88
const ZOOM = 12

/** Web Mercator, as a fraction of the world map from its north-west corner. */
function world([lng, lat]: Position): [number, number] {
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180
  return [(lng + 180) / 360, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2]
}

/**
 * A small still map with a pin, or a planned event's shape. Plain tile images,
 * not a Leaflet map: the start page shows many, and these use the same
 * offline tile cache.
 */
export default function MiniMap({ position, footprint }: { position: { lat: number; lng: number } | null; footprint?: Footprint }) {
  if (!position && !footprint) {
    return (
      <div style={{ width: SIZE, height: SIZE }} className="flex shrink-0 items-center justify-center rounded bg-slate-200 text-xs text-slate-600">
        No position
      </div>
    )
  }
  let zoom = ZOOM
  let [cx, cy] = position ? world([position.lng, position.lat]) : [0, 0]
  if (footprint) {
    const b = boundsOf(footprint)
    const [w, n] = world([b.west, b.north])
    const [e, s] = world([b.east, b.south])
    ;[cx, cy] = [(w + e) / 2, (n + s) / 2]
    const span = Math.max(e - w, s - n, 1e-9)
    zoom = Math.max(1, Math.min(15, Math.floor(Math.log2((SIZE * 0.8) / 256 / span))))
  }
  const n = 2 ** zoom
  const px = n * 256
  const left = cx * px - SIZE / 2
  const top = cy * px - SIZE / 2
  const tiles: { tx: number; ty: number }[] = []
  for (let tx = Math.floor(left / 256); tx * 256 < left + SIZE; tx++) {
    for (let ty = Math.floor(top / 256); ty * 256 < top + SIZE; ty++) if (ty >= 0 && ty < n) tiles.push({ tx, ty })
  }
  return (
    <div style={{ width: SIZE, height: SIZE }} className="relative shrink-0 overflow-hidden rounded bg-slate-200" aria-hidden>
      {tiles.map(({ tx, ty }) => (
        <img
          key={`${tx}/${ty}`}
          src={TILE_URL.replace('{z}', String(zoom)).replace('{x}', String(((tx % n) + n) % n)).replace('{y}', String(ty))}
          alt=""
          loading="lazy"
          onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
          className="absolute max-w-none"
          style={{ left: tx * 256 - left, top: ty * 256 - top, width: 256, height: 256 }}
        />
      ))}
      {footprint ? (
        <svg width={SIZE} height={SIZE} className="absolute inset-0">
          {footprint.map((s, i) => {
            const pts = pointsOf(s).map((p) => world(p)).map(([x, y]) => `${(x * px - left).toFixed(1)},${(y * px - top).toFixed(1)}`).join(' ')
            return s.type === 'Polygon' ? (
              <polygon key={i} points={pts} fill="#0f766e55" stroke="#0f766e" strokeWidth={2} />
            ) : (
              <polyline key={i} points={pts} fill="none" stroke="#0f766e" strokeWidth={3} strokeLinejoin="round" />
            )
          })}
        </svg>
      ) : (
        <img src="/logo-pin.png" alt="" className="absolute h-7 max-w-none -translate-x-1/2 -translate-y-full" style={{ left: SIZE / 2, top: SIZE / 2 }} />
      )}
    </div>
  )
}
