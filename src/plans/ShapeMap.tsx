import { useMemo } from 'react'
import { MapContainer, Polygon, Polyline, TileLayer } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { OSM_ATTRIBUTION, TILE_URL } from '../map/LocationPicker'
import { boundsOf, pointsOf, type Footprint, type Position } from './geo'

export const latLngs = (pts: Position[]) => pts.map(([lng, lat]) => [lat, lng] as [number, number])
export const toBounds = (fp: Footprint): [[number, number], [number, number]] => {
  const b = boundsOf(fp)
  return [[b.south, b.west], [b.north, b.east]]
}

/** A planned or visited area on a map. */
export default function ShapeMap({ footprint, className }: { footprint: Footprint; className?: string }) {
  const bounds = useMemo(() => toBounds(footprint), [footprint])
  return (
    <div className={className}>
      <MapContainer bounds={bounds} boundsOptions={{ padding: [20, 20], maxZoom: 16 }} className="h-full w-full">
        <TileLayer url={TILE_URL} attribution={OSM_ATTRIBUTION} />
        {footprint.map((s, i) =>
          s.type === 'Polygon' ? (
            <Polygon key={i} positions={latLngs(pointsOf(s))} pathOptions={{ color: '#0f766e', weight: 3 }} />
          ) : (
            <Polyline key={i} positions={latLngs(pointsOf(s))} pathOptions={{ color: '#0f766e', weight: 5 }} />
          ),
        )}
      </MapContainer>
    </div>
  )
}
