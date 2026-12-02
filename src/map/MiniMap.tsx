import { TILE_URL } from './LocationPicker'

const SIZE = 88
const ZOOM = 12

/**
 * A small still map with a pin. Plain tile images, not a Leaflet map: the
 * start page shows many, and these use the same offline tile cache.
 */
export default function MiniMap({ position }: { position: { lat: number; lng: number } | null }) {
  if (!position) {
    return (
      <div style={{ width: SIZE, height: SIZE }} className="flex shrink-0 items-center justify-center rounded bg-slate-200 text-xs text-slate-600">
        No position
      </div>
    )
  }
  const n = 2 ** ZOOM
  const lat = (Math.max(-85, Math.min(85, position.lat)) * Math.PI) / 180
  // The pin, in pixels from the north-west corner of the world map.
  const x = ((position.lng + 180) / 360) * n * 256
  const y = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n * 256
  const left = x - SIZE / 2
  const top = y - SIZE / 2
  const tiles: { tx: number; ty: number }[] = []
  for (let tx = Math.floor(left / 256); tx * 256 < left + SIZE; tx++) {
    for (let ty = Math.floor(top / 256); ty * 256 < top + SIZE; ty++) if (ty >= 0 && ty < n) tiles.push({ tx, ty })
  }
  return (
    <div style={{ width: SIZE, height: SIZE }} className="relative shrink-0 overflow-hidden rounded bg-slate-200" aria-hidden>
      {tiles.map(({ tx, ty }) => (
        <img
          key={`${tx}/${ty}`}
          src={TILE_URL.replace('{z}', String(ZOOM)).replace('{x}', String(((tx % n) + n) % n)).replace('{y}', String(ty))}
          alt=""
          loading="lazy"
          onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
          className="absolute max-w-none"
          style={{ left: tx * 256 - left, top: ty * 256 - top, width: 256, height: 256 }}
        />
      ))}
      <img src="/logo-pin.png" alt="" className="absolute h-7 max-w-none -translate-x-1/2 -translate-y-full" style={{ left: SIZE / 2, top: SIZE / 2 }} />
    </div>
  )
}
