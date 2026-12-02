import { describe, expect, it } from 'vitest'
import { areaM2, describeShape, distanceM, lengthM, MAX_POINTS, parseShapes, pointRadius, pointsOf, simplify, toWkt, type Footprint, type Position } from './geo'

const square: Footprint = [{ type: 'Polygon', coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]] }]
const line: Footprint = [{ type: 'LineString', coordinates: [[-88, 33], [-87, 33]] }]

describe('shapes', () => {
  it('measures distance, length and area', () => {
    expect(distanceM(square, { lat: 0.005, lng: 0.005 })).toBe(0)
    expect(distanceM(square, { lat: 0.005, lng: 0.011 })).toBeCloseTo(111.3, 0)
    expect(distanceM(line, { lat: 33.001, lng: -87.5 })).toBeCloseTo(111, 0)
    expect(distanceM(line, { lat: 33, lng: -88.001 })).toBeCloseTo(93.4, 0)
    expect(lengthM(line[0].coordinates as Position[]) / 1000).toBeCloseTo(93.25, 1)
    expect(areaM2(pointsOf(square[0])) / 1e6).toBeCloseTo(1.239, 2)
    expect(describeShape(line[0])).toBe('Line, 93.3 km')
  })
  it('places the point on the shape, with a radius that holds it all', () => {
    const p = pointRadius(line)
    expect(p.lng).toBeCloseTo(-87.5, 5)
    expect(p.lat).toBeCloseTo(33, 5)
    expect(p.radiusM / 1000).toBeCloseTo(46.6, 0)
  })
  it('writes WKT', () => {
    expect(toWkt(line)).toBe('LINESTRING (-88 33, -87 33)')
    expect(toWkt(square)).toBe('POLYGON ((0 0, 0.01 0, 0.01 0.01, 0 0.01, 0 0))')
    expect(toWkt([...line, ...line])).toBe('MULTILINESTRING ((-88 33, -87 33), (-88 33, -87 33))')
    expect(toWkt([...line, ...square])).toMatch(/^GEOMETRYCOLLECTION \(LINESTRING \(.*POLYGON \(\(/)
  })
  it('thins a long track without moving it far', () => {
    const pts = Array.from({ length: 20_000 }, (_, i): Position => [-88 + i * 1e-4, 33 + 0.02 * Math.sin(i / 300) + (i % 2) * 1e-5])
    const { footprint, movedM } = simplify([{ type: 'LineString', coordinates: pts }])
    expect(pointsOf(footprint[0]).length).toBeLessThanOrEqual(MAX_POINTS)
    expect(movedM).toBeLessThan(20)
    expect(Math.max(...pts.filter((_, i) => i % 500 === 0).map(([lng, lat]) => distanceM(footprint, { lng, lat })))).toBeLessThanOrEqual(movedM + 0.1)
  })
})

describe('files', () => {
  it('reads GeoJSON, KML and GPX', () => {
    const gj = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-88, 33, 90], [-87, 33, 91]] } }, { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] } }] }
    expect(parseShapes(JSON.stringify(gj))).toEqual(line)
    expect(parseShapes('<?xml version="1.0"?><kml xmlns="x"><Placemark><LineString><coordinates>\n-88,33,0 -87,33,0\n</coordinates></LineString></Placemark></kml>')).toEqual(line)
    expect(parseShapes('<kml><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 0.01,0 0.01,0.01 0,0.01 0,0</coordinates></LinearRing></outerBoundaryIs></Polygon></kml>')).toEqual(square)
    expect(parseShapes('<gpx version="1.1"><trk><trkseg><trkpt lat="33" lon="-88"><ele>1</ele></trkpt><trkpt lon="-87" lat="33"/></trkseg></trk></gpx>')).toEqual(line)
  })
  it('explains what is wrong with others', () => {
    expect(() => parseShapes('hello')).toThrow(/GeoJSON, KML or GPX/)
    expect(() => parseShapes('{"type":"Point","coordinates":[1,2]}')).toThrow(/no lines or areas/)
    expect(() => parseShapes('{"type":"LineString","coordinates":[[500000,3700000],[500100,3700000]]}')).toThrow(/latitude and longitude/)
  })
})
