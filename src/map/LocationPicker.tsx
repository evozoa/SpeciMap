import { useEffect, useMemo, useRef } from 'react'
import L from 'leaflet'
import { Circle, MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'

// Vite bundling breaks Leaflet's default icon URL resolution.
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

export const TILE_URL =
  (import.meta.env.VITE_TILE_URL as string | undefined) ??
  'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

export const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

export interface LatLng {
  lat: number
  lng: number
}

interface Props {
  /** The pin; null until there is a real position to put it at. */
  value: LatLng | null
  /** Where to look meanwhile, e.g. the last place recorded. */
  start?: LatLng | null
  /** The GPS position, while it decides where the pin is. */
  gps?: LatLng | null
  accuracyM?: number | null
  onChange: (next: LatLng) => void
  /** Non-interactive display mode (record detail view). */
  readOnly?: boolean
  className?: string
}

function Recenter({ value }: { value: LatLng }) {
  const map = useMap()
  useEffect(() => {
    map.setView([value.lat, value.lng])
    // Only when the value identity changes from outside (e.g. better GPS fix).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.lat, value.lng])
  return null
}

/** Close enough in to place a pin by hand. */
const PLACE_ZOOM = 14

/** With no pin yet: a tap places it, or first zooms in on a distant view. */
function PlacePin({ onPlace }: { onPlace: (p: LatLng) => void }) {
  const map = useMapEvents({
    click(e) {
      if (map.getZoom() < PLACE_ZOOM) map.setView(e.latlng, Math.min(PLACE_ZOOM, map.getZoom() + 4))
      else onPlace({ lat: e.latlng.lat, lng: e.latlng.lng })
    },
  })
  return null
}

/** Moves to the GPS position when it first arrives, unless a pin was placed. */
function Arrive({ at }: { at: LatLng | null }) {
  const map = useMap()
  const arrived = at !== null
  const seen = useRef(arrived)
  useEffect(() => {
    if (at && !seen.current) map.setView([at.lat, at.lng], 17)
    seen.current = arrived
    // Only on arrival: later fixes must not move the map under a finger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived, map])
  return null
}

/**
 * Draggable-pin location confirmation. Works offline too: with no cached
 * tiles the map is a gray canvas but the pin stays draggable and the
 * coordinates remain visible.
 */
export default function LocationPicker({
  value,
  start,
  gps,
  accuracyM,
  onChange,
  readOnly,
  className,
}: Props) {
  const eventHandlers = useMemo(
    () => ({
      dragend(e: L.DragEndEvent) {
        const pos = (e.target as L.Marker).getLatLng()
        onChange({ lat: pos.lat, lng: pos.lng })
      },
    }),
    [onChange],
  )

  // Filled by position: a percentage height is zero in a box sized by flex.
  return (
    <div className={`relative ${className ?? ''}`}>
      <div className="absolute inset-0">
        <MapContainer
          center={value ? [value.lat, value.lng] : start ? [start.lat, start.lng] : [25, -60]}
          zoom={value ? 17 : start ? PLACE_ZOOM : 2}
          className="h-full w-full"
          attributionControl={false}
        >
          <TileLayer url={TILE_URL} />
          {value && accuracyM != null && accuracyM > 0 && (
            <Circle
              center={[value.lat, value.lng]}
              radius={accuracyM}
              pathOptions={{ color: '#0f766e', weight: 1, fillOpacity: 0.1 }}
            />
          )}
          {value ? (
            <Marker
              position={[value.lat, value.lng]}
              draggable={!readOnly}
              eventHandlers={readOnly ? undefined : eventHandlers}
            />
          ) : (
            !readOnly && <PlacePin onPlace={onChange} />
          )}
          {!readOnly && <Arrive at={gps ?? null} />}
          {readOnly && value && <Recenter value={value} />}
        </MapContainer>
      </div>
    </div>
  )
}
