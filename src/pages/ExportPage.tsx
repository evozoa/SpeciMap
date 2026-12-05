import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { buildPackage } from '../export/package'
import { collectingOrigin } from '../specimens/origin'
import { buildSpecimens } from '../specimens/view'
import { isFullRes } from '../lib/image'
import { useAuth } from '../auth/AuthProvider'
import { cachedMemberships, canEdit } from '../custody/api'
import { setPrefs, usePrefs, type BasisOfRecord, type PhotoLicense } from '../lib/prefs'

const BASIS_LABEL: Record<BasisOfRecord, string> = {
  HumanObservation: 'Photo voucher (the photos are the voucher)',
  PreservedSpecimen: 'Preserved specimen (physical voucher)',
  MaterialSample: 'Material sample (tissue, fin clip)',
}

const LICENSE_LABEL: Record<PhotoLicense, string> = {
  'CC0-1.0': 'CC0 (public domain)',
  'CC-BY-4.0': 'CC BY 4.0 (credit required)',
  'CC-BY-NC-4.0': 'CC BY-NC 4.0 (credit, non-commercial)',
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const field = 'rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2'

export default function ExportPage() {
  const prefs = usePrefs('exportPrefs')
  const userId = useAuth().session?.user.id
  const [team, setTeam] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  // Specimens, by the local date they were collected (for one sorted out of a
  // lot, the lot's date; its own first capture if the lot isn't on this device).
  // Teammates' specimens are left out unless asked for, so that two people
  // don't each submit the same ones.
  const selected = useLiveQuery(async () => {
    const orgs = await cachedMemberships()
    const all = buildSpecimens(await db.records.toArray(), await db.specimens.toArray()).filter(
      (v) => team || v.captures.some((r) => r.collectorId === userId) || canEdit(v.custody, userId, orgs),
    )
    const origins = await Promise.all(all.map((v) => collectingOrigin(v)))
    return all.filter((v, i) => {
      const o = origins[i]
      const day = new Date((o.known ? o.first : v.first).capturedAt).toLocaleDateString('en-CA')
      return (!from || day >= from) && (!to || day <= to)
    })
  }, [from, to, team, userId])
  const photoStats = useLiveQuery(async () => {
    if (!selected) return null
    const ids = selected.flatMap((v) => v.captures.map((r) => r.id))
    const photos = await db.photos.where('recordId').anyOf(ids).toArray()
    return {
      count: photos.length,
      mb: photos.reduce((n, p) => n + p.bytes, 0) / 1e6,
      fullRes: photos.filter(isFullRes).length,
    }
  }, [selected])

  const records = selected ?? []
  const noSpecies = records.filter((v) => !v.species && v.kind !== 'edna_filter').length
  const disagree = records.filter((v) => v.disagreement || v.reuseSuspects.length).length
  const missing = [
    !prefs.recordedBy.trim() && 'collector name',
    !prefs.institutionCode.trim() && 'institution code',
  ].filter(Boolean)

  async function run(withPhotos: boolean) {
    setError(null)
    setWarnings([])
    setBusy('Preparing…')
    try {
      const result = await buildPackage(records, prefs, {
        withPhotos,
        userId,
        onProgress: (done, total) => setBusy(`Adding photos… ${done}/${total}`),
      })
      download(result.blob, result.fileName)
      setWarnings(result.warnings)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Link to="/settings" className="text-sm text-slate-600 underline">
          ← Settings
        </Link>
        <h1 className="text-xl font-bold">Darwin Core export</h1>
      </header>

      <p className="text-sm text-slate-600">
        A package for a museum: Darwin Core spreadsheets plus the photos named by
        tag ID. The vial tag goes in <i>materialEntityID</i>; the museum assigns the
        catalog number.
      </p>

      <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4 text-sm">
        <h2 className="font-semibold">Museum and collector</h2>
        <label className="flex flex-col gap-1">
          Collector name <span className="text-xs text-slate-600">recordedBy, photo credit</span>
          <input
            value={prefs.recordedBy}
            onChange={(e) => void setPrefs('exportPrefs', { recordedBy: e.target.value })}
            placeholder="Name as it should appear on records"
            className={field}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            Institution code
            <input
              value={prefs.institutionCode}
              onChange={(e) =>
                void setPrefs('exportPrefs', { institutionCode: e.target.value.toUpperCase() })
              }
              placeholder="e.g. AUM"
              className={field}
            />
          </label>
          <label className="flex flex-col gap-1">
            Collection code
            <input
              value={prefs.collectionCode}
              onChange={(e) => void setPrefs('exportPrefs', { collectionCode: e.target.value })}
              placeholder="e.g. Fishes"
              className={field}
            />
          </label>
        </div>
        <label className="flex flex-col gap-1">
          Record type
          <select
            value={prefs.basisOfRecord}
            onChange={(e) =>
              void setPrefs('exportPrefs', { basisOfRecord: e.target.value as BasisOfRecord })
            }
            className={field}
          >
            {Object.entries(BASIS_LABEL).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Photo license
          <select
            value={prefs.license}
            onChange={(e) => void setPrefs('exportPrefs', { license: e.target.value as PhotoLicense })}
            className={field}
          >
            {Object.entries(LICENSE_LABEL).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="flex flex-col gap-3 rounded-lg bg-sky-50 p-4 text-sm">
        <h2 className="font-semibold">Records</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
          </label>
          <label className="flex flex-col gap-1">
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={field} />
          </label>
        </div>
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={team} onChange={(e) => setTeam(e.target.checked)} className="h-5 w-5 accent-teal-700" />
          <span>
            Include teammates' specimens
            <span className="block text-xs text-slate-600">From shared events, credited to them. Agree first who submits them.</span>
          </span>
        </label>
        <p className="text-slate-700">
          {records.length} specimen{records.length === 1 ? '' : 's'}
          {photoStats &&
            `, ${photoStats.count} photo${photoStats.count === 1 ? '' : 's'} (~${photoStats.mb.toFixed(0)} MB on this phone)`}
        </p>
        {photoStats && photoStats.count > 0 && photoStats.fullRes < photoStats.count && (
          <p className="text-xs text-amber-800">
            {photoStats.count - photoStats.fullRes} photo(s) are reduced to 2048 px. For photo
            vouchers, turn on full-resolution photos in Settings before capturing.
          </p>
        )}
        {noSpecies > 0 && (
          <p className="text-xs text-amber-800">{noSpecies} specimen(s) have no species name.</p>
        )}
        {disagree > 0 && (
          <p className="text-xs text-amber-800">
            {disagree} specimen(s) have disagreeing identifications or a possible reused tag. Review
            them first; disagreements are noted in taxonRemarks.
          </p>
        )}
      </section>

      {missing.length > 0 && (
        <p className="text-sm text-amber-800">Add the {missing.join(' and ')} first.</p>
      )}
      <div className="flex flex-col gap-2">
        <button
          onClick={() => void run(true)}
          disabled={!!busy || missing.length > 0 || records.length === 0}
          className="rounded-lg bg-teal-700 text-white px-4 py-3 font-semibold disabled:opacity-40"
        >
          Download package (.zip with photos)
        </button>
        <button
          onClick={() => void run(false)}
          disabled={!!busy || missing.length > 0 || records.length === 0}
          className="rounded-lg bg-slate-200 px-4 py-3 font-semibold disabled:opacity-40"
        >
          Spreadsheet only (.csv)
        </button>
      </div>
      {busy && <p className="text-center text-sm text-slate-600">{busy}</p>}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {warnings.length > 0 && (
        <ul className="list-disc rounded-lg bg-amber-50 p-3 pl-6 text-xs text-amber-900">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
