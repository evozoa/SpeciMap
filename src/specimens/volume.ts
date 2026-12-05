/** Volume filtered, entered in mL or L and stored in mL. */
export type VolumeUnit = 'mL' | 'L'
export interface VolumeEntry {
  text: string
  unit: VolumeUnit
}

/** As the server's check: a filter never takes more than 1000 L. */
export const MAX_ML = 1_000_000

/** mL; null if left blank, undefined if it isn't a possible volume. */
export function toMl({ text, unit }: VolumeEntry): number | null | undefined {
  if (!text.trim()) return null
  const n = Number(text) * (unit === 'L' ? 1000 : 1)
  if (!Number.isFinite(n) || n < 0 || n > MAX_ML) return undefined
  return Math.round(n * 1000) / 1000
}

export function fromMl(ml: number | null): VolumeEntry {
  if (ml == null) return { text: '', unit: 'mL' }
  return ml >= 1000 ? { text: String(ml / 1000), unit: 'L' } : { text: String(ml), unit: 'mL' }
}
