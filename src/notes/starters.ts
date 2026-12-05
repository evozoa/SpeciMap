/**
 * Starter templates. "Stream fish" and "eDNA filter" follow a paper field
 * sheet in use; collector, number, date, time, position, place and method are
 * on every event already. Prompts shared between templates share their key,
 * so a team's answers can be read together.
 */
import type { NoteTemplate, Prompt } from './model'

const LENGTH = ['m', 'ft']
const q = {
  waterTemp: { key: 'water-temp', label: 'Water temperature', type: 'number', units: ['°C', '°F'] },
  airTemp: { key: 'air-temp', label: 'Air temperature', type: 'number', units: ['°C', '°F'] },
  wind: { key: 'wind', label: 'Wind', type: 'choice', options: ['Calm', 'Light', 'Moderate', 'Strong'] },
  skies: { key: 'skies', label: 'Skies', type: 'choice', options: ['Clear', 'Partly cloudy', 'Overcast', 'Fog'] },
  precipitation: { key: 'precipitation', label: 'Precipitation', type: 'choice', options: ['None', 'Drizzle', 'Rain', 'Heavy rain', 'Snow or ice'] },
  current: { key: 'current', label: 'Current', type: 'choice', options: ['Still', 'Slow', 'Moderate', 'Fast'] },
  visibility: { key: 'visibility', label: 'Visibility', type: 'number', units: ['cm', 'm', 'in', 'ft'], hint: 'How far you can see into the water, or Secchi depth' },
  color: { key: 'color', label: 'Water color', type: 'choice', options: ['Clear', 'Tea-stained', 'Green', 'Brown or muddy'] },
  gauge: { key: 'gauge-height', label: 'Gauge height', type: 'number', units: ['ft', 'm'], hint: 'Only if you read a staff gauge on site' },
  substrate: { key: 'substrate', label: 'Substrate', type: 'choices', options: ['Bedrock', 'Boulder', 'Cobble', 'Gravel', 'Sand', 'Silt', 'Clay', 'Wood or leaves'] },
  riparian: { key: 'riparian', label: 'Riparian vegetation', type: 'choices', options: ['None', 'Forest', 'Shrubs', 'Grass', 'Wetland', 'Pasture', 'Crops', 'Developed'] },
  shade: { key: 'shade', label: 'Shade cover', type: 'choice', options: ['None', '1–25%', '26–50%', '51–75%', '76–100%'] },
  aquatic: { key: 'aquatic-vegetation', label: 'Aquatic vegetation', type: 'choices', options: ['None', 'Submerged', 'Emergent', 'Floating', 'Algae'] },
  width: { key: 'stream-width', label: 'Stream width', type: 'range', units: LENGTH },
  riffle: { key: 'riffle-interval', label: 'Riffle interval', type: 'range', units: LENGTH },
  offshore: { key: 'distance-offshore', label: 'Distance offshore', type: 'range', units: LENGTH },
  waterDepth: { key: 'water-depth', label: 'Water depth', type: 'range', units: LENGTH, hint: 'From the surface to the bottom' },
  captureDepth: { key: 'capture-depth', label: 'Capture depth', type: 'range', units: LENGTH, hint: 'Where you sampled; the shoreline is 0', depth: true },
  preservation: { key: 'preservation', label: 'Original preservation', type: 'choices', options: ['None', 'Formalin', 'Ethanol', 'Liquid nitrogen'] },
  drainage: { key: 'drainage', label: 'Drainage', type: 'text' },
} satisfies Record<string, Prompt>

export const STARTERS: NoteTemplate[] = [
  {
    id: 'starter:stream-fish',
    name: 'Stream fish',
    prompts: [
      q.captureDepth, q.waterDepth, q.width, q.current, q.substrate, q.riparian, q.shade, q.aquatic, q.waterTemp, q.visibility, q.color,
      q.gauge, q.airTemp, q.wind, q.skies, q.precipitation, q.riffle, q.offshore, q.drainage, q.preservation,
    ],
  },
  {
    id: 'starter:lake',
    name: 'Lake',
    prompts: [
      q.captureDepth, q.waterDepth, q.offshore, q.substrate, q.aquatic, q.waterTemp, q.visibility, q.color,
      { key: 'waves', label: 'Waves', type: 'choice', options: ['Flat', 'Ripples', 'Small waves', 'Whitecaps'] },
      q.wind, q.skies, q.preservation,
    ],
  },
  {
    id: 'starter:edna',
    name: 'eDNA filter',
    prompts: [
      { key: 'filter-type', label: 'Filter type', type: 'choice', options: ['Cellulose nitrate', 'Glass fiber', 'Polyethersulfone (PES)', 'PVDF', 'Enclosed (Sterivex)'] },
      { key: 'pore-size', label: 'Pore size', type: 'number', units: ['µm'] },
      { key: 'filter-preservation', label: 'Filter preservation', type: 'choice', options: ['Ethanol', "Longmire's buffer", 'ATL buffer', 'Silica', 'Frozen'] },
      { key: 'field-blank', label: 'Field blank taken', type: 'choice', options: ['Yes', 'No'] },
      q.captureDepth,
    ],
  },
  {
    id: 'starter:birds',
    name: 'Bird survey',
    prompts: [
      { key: 'survey-type', label: 'Survey type', type: 'choice', options: ['Stationary count', 'Traveling count', 'Area search', 'Incidental'] },
      { key: 'duration', label: 'Duration', type: 'number', units: ['min', 'h'] },
      { key: 'distance-covered', label: 'Distance covered', type: 'number', units: ['km', 'mi', 'm'] },
      { key: 'observers', label: 'Number of observers', type: 'number', units: [] },
      { key: 'complete-list', label: 'All species detected were recorded', type: 'choice', options: ['Yes', 'No'], hint: 'Yes means a species not listed was not detected' },
      { key: 'detected-by', label: 'Detected by', type: 'choices', options: ['Sight', 'Sound', 'Playback'] },
      { key: 'noise', label: 'Background noise', type: 'choice', options: ['None', 'Low', 'Moderate', 'High'] },
      q.wind, q.skies, q.precipitation, q.airTemp,
    ],
  },
  {
    id: 'starter:roadkill',
    name: 'Roadkill survey',
    prompts: [
      { key: 'travel', label: 'Surveyed from', type: 'choice', options: ['On foot', 'Bicycle', 'Vehicle'] },
      { key: 'speed', label: 'Speed', type: 'number', units: ['km/h', 'mph'] },
      { key: 'observers', label: 'Number of observers', type: 'number', units: [] },
      { key: 'road-surface', label: 'Road surface', type: 'choice', options: ['Paved', 'Gravel', 'Dirt'] },
      { key: 'traffic', label: 'Traffic', type: 'choice', options: ['None', 'Light', 'Moderate', 'Heavy'] },
      { key: 'roadside', label: 'Roadside habitat', type: 'choices', options: ['Forest', 'Grass', 'Wetland', 'Open water', 'Pasture', 'Crops', 'Developed'] },
      { key: 'last-survey', label: 'Days since the road was last surveyed', type: 'number', units: ['days'] },
      q.skies, q.precipitation, q.airTemp,
    ],
  },
]
