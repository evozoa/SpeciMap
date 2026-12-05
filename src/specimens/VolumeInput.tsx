import { toMl, type VolumeEntry, type VolumeUnit } from './volume'

/** The optional volume box for an eDNA filter. */
export default function VolumeInput({
  value,
  onChange,
  onLeave,
}: {
  value: VolumeEntry
  onChange: (v: VolumeEntry) => void
  /** Focus left both the number and its unit. */
  onLeave?: () => void
}) {
  return (
    <div
      className="flex flex-col gap-1"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onLeave?.()
      }}
    >
      <div className="flex gap-2">
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          aria-label="Volume filtered"
          placeholder="Volume filtered (optional)"
          value={value.text}
          onChange={(e) => onChange({ ...value, text: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && onLeave?.()}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-4 py-3"
        />
        <select
          aria-label="Volume unit"
          value={value.unit}
          onChange={(e) => onChange({ ...value, unit: e.target.value as VolumeUnit })}
          className="rounded-lg border border-slate-300 bg-white px-3 py-3"
        >
          <option>mL</option>
          <option>L</option>
        </select>
      </div>
      {toMl(value) === undefined && <p className="text-sm text-red-700">Enter a volume from 0 to 1000 L, or leave it blank.</p>}
    </div>
  )
}
