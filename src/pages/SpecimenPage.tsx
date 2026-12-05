import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { db, type LocalPhoto, type LocalRecord, type SpecimenKind, type Taxon } from '../db/schema'
import { confirmTaxon, keepSpeciesAsTyped, needsNameCheck } from '../db/drafts'
import SpeciesInput from '../components/SpeciesInput'
import InatRecordPanel from '../inat/InatRecordPanel'
import { usePhotoUrl } from '../lib/photoUrl'
import { formatTagId, parseTagId } from '../lib/tagid'
import LocationPicker from '../map/LocationPicker'
import { collectingOrigin } from '../specimens/origin'
import { lotBalance, sortedFrom } from '../specimens/lots'
import { KIND_NAMES, distanceMetres, specimenView, type SpecimenView } from '../specimens/view'
import {
  confirmSameSpecimen,
  moveCaptureToTag,
  setIndividualCount, setVolume,
  setSpecimenSpecies,
} from '../specimens/store'
import { fromMl, toMl } from '../specimens/volume'
import VolumeInput from '../specimens/VolumeInput'
import { describeSubsample } from '../subsamples/store'
import { LocationHistory, ScanBanner } from '../scans/ScanViews'
import CustodyPanel from '../custody/CustodyPanel'
import StorageLine from '../boxes/StorageLine'
import { cachedMemberships, canEdit } from '../custody/api'
import { setComposition, setKind, setParentLot } from '../specimens/store'
import type { LotPart } from '../db/schema'
import { locationHistory } from '../scans/store'
import { syncAll, syncEngine } from '../sync/triggers'

function Photo({ photo }: { photo: LocalPhoto }) {
  const url = usePhotoUrl(photo)
  return url ? (
    <img src={url} className="w-full rounded-lg object-cover" />
  ) : (
    <div className="aspect-square w-full rounded-lg bg-white ring-1 ring-inset ring-slate-300" />
  )
}

const kick = () => void syncEngine.kick()
/** Everything, including specimen-level changes such as a holder's identification. */
const upload = () => void (navigator.onLine && syncAll())

function describeDistance(m: number) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`
}

/** "You", a teammate's name if known from a shared event, or neither. */
function CollectorName({ id, userId }: { id: string; userId: string | undefined }) {
  const name = useLiveQuery(async () => (await db.outingPeople.filter((p) => p.userId === id).first())?.name, [id])
  return <>{id === userId ? 'You' : name || 'Another collector'}</>
}

// ---- Identification ------------------------------------------------------

function SpeciesField({ view, userId, editable }: { view: SpecimenView; userId: string | undefined; editable: boolean }) {
  const saved = view.species
  const savedTaxon = view.taxon
  const [value, setValue] = useState(saved)
  const [taxon, setTaxon] = useState<Taxon | null>(savedTaxon)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setValue(saved)
    setTaxon(savedTaxon)
  }, [saved, savedTaxon])

  const dirty = value.trim() !== saved || (taxon?.id ?? null) !== (savedTaxon?.id ?? null)
  const save = (name = value, picked = taxon) => {
    if (!userId || !editable) return
    if (name.trim() === saved && (picked?.id ?? null) === (savedTaxon?.id ?? null)) return
    setError(null)
    void setSpecimenSpecies(view.captures, userId, name, picked)
      .then(upload)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const check = view.identification && needsNameCheck(view.identification) && !dirty

  if (!editable) {
    return (
      <p className="rounded-lg bg-sky-50 p-4 text-sm">
        <span className="text-slate-600">Species</span> {saved ? <i className="text-base">{saved}</i> : 'Not identified yet'}
      </p>
    )
  }
  return (
    <form
      className="flex flex-col gap-1 rounded-lg bg-sky-50 p-4"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <label htmlFor="species" className="text-sm text-slate-600">
        Species <span className="text-xs">(scientificName)</span>
      </label>
      <div className="flex items-start gap-2">
        <SpeciesInput
          id="species"
          value={value}
          taxon={taxon}
          onChange={(name, picked) => {
            setValue(name)
            setTaxon(picked)
            if (picked) save(name, picked)
          }}
          onBlur={() => save()}
          className="rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 placeholder:text-slate-500"
        />
        <button
          type="submit"
          disabled={!dirty}
          className="rounded bg-teal-700 text-white px-3 py-2 text-sm font-semibold disabled:opacity-40"
        >
          Save
        </button>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {check && <NameCheck record={view.identification!} />}
    </form>
  )
}

/** "Did you mean" for a name iNaturalist didn't match exactly. */
function NameCheck({ record }: { record: LocalRecord }) {
  const review = record.taxonReview!
  const typed = review.for
  const run = (p: Promise<void>) => void p.then(kick)
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      {review.candidates.length === 0 ? (
        <p className="text-amber-900">
          iNaturalist has no taxon called <i>{typed}</i> or anything close.
        </p>
      ) : (
        <p className="text-amber-900">
          <i>{typed}</i> isn't an exact iNaturalist name. Did you mean:
        </p>
      )}
      {review.candidates.map((t) => {
        // A synonym of the taxon (e.g. an older genus): offer to keep the name.
        const synonym =
          t.matched?.toLowerCase() === typed.toLowerCase() &&
          t.name.toLowerCase() !== typed.toLowerCase()
        return (
          <div key={t.id} className="flex flex-col gap-1 rounded bg-sky-50 p-2">
            <div>
              <span className="italic">{t.name}</span>
              {t.rank !== 'species' && <span className="text-slate-600"> ({t.rank})</span>}
              {t.commonName && <span className="text-slate-600"> · {t.commonName}</span>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => run(confirmTaxon(record.id, t))}
                className="rounded bg-teal-700 text-white px-3 py-1 font-semibold"
              >
                Use <i>{t.name}</i>
              </button>
              {synonym && (
                <button
                  type="button"
                  onClick={() => run(confirmTaxon(record.id, t, { keepName: true }))}
                  className="rounded bg-slate-200 px-3 py-1"
                >
                  Keep <i>{typed}</i>, link to this taxon
                </button>
              )}
            </div>
          </div>
        )
      })}
      <button
        type="button"
        onClick={() => void keepSpeciesAsTyped(record.id)}
        className="self-start text-slate-600 underline"
      >
        Keep <i>{typed}</i> as typed
      </button>
    </div>
  )
}

/** Captures name different taxa: show each and let the collector pick. */
function Disagreement({ view, userId }: { view: SpecimenView; userId: string | undefined }) {
  const choices = new Map<string, LocalRecord>()
  for (const r of view.captures) {
    const name = r.species?.trim()
    if (name && !choices.has(name.toLowerCase())) choices.set(name.toLowerCase(), r)
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
      <p className="font-semibold text-amber-900">Identifications disagree</p>
      <p className="text-amber-900">
        Captures of this specimen were identified differently. Pick the identification to keep;
        each capture's own identification stays in its history.
      </p>
      {[...choices.values()].map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-2 rounded bg-sky-50 p-2">
          <span>
            <i>{r.species}</i>
            <span className="block text-xs text-slate-600">
              <CollectorName id={r.collectorId} userId={userId} />,{' '}
              {new Date(r.identifiedAt ?? r.capturedAt).toLocaleString()}
            </span>
          </span>
          <button
            onClick={() =>
              userId && void setSpecimenSpecies(view.captures, userId, r.species!, r.taxon ?? null).then(upload)
            }
            className="rounded bg-teal-700 text-white px-3 py-1 font-semibold"
          >
            Use
          </button>
        </div>
      ))}
    </div>
  )
}

// ---- Tag reuse -----------------------------------------------------------

function MoveCapture({ capture }: { capture: LocalRecord }) {
  const [open, setOpen] = useState(false)
  const [entry, setEntry] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="rounded bg-slate-200 px-3 py-1">
        Different fish: move to its new tag
      </button>
    )
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        const tag = parseTagId(entry)
        if (!tag) return setError('Not a valid tag ID; check the last (check) character.')
        if (tag === capture.tagId) return setError('That is the same tag.')
        void moveCaptureToTag(capture.id, tag).then(kick)
      }}
    >
      <input
        value={entry}
        onChange={(e) => setEntry(e.target.value)}
        placeholder="New tag ID, e.g. 7Q4M-K2XR-C"
        autoCapitalize="characters"
        className="rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 font-mono"
      />
      {error && <p className="text-xs text-red-700">{error}</p>}
      <button className="rounded bg-teal-700 text-white px-3 py-1 font-semibold">Move capture</button>
    </form>
  )
}

function TagReuse({ view }: { view: SpecimenView }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 p-4 text-sm">
      <p className="font-semibold text-red-800">Possible tag reuse</p>
      <p className="text-red-800">
        This tag was captured far apart in time or place. If it's one fish, confirm it. If a
        reprinted or reused tag ended up on a second fish, give that fish a new tag and move its
        capture there.
      </p>
      {view.reuseSuspects.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded bg-sky-50 p-2">
          <span className="text-xs text-slate-600">
            {new Date(r.capturedAt).toLocaleString()} ·{' '}
            {describeDistance(distanceMetres(view.first, r))} from the first capture
            {r.species ? (
              <>
                {' '}
                · <i>{r.species}</i>
              </>
            ) : null}
          </span>
          <MoveCapture capture={r} />
        </div>
      ))}
      <button
        onClick={() => void confirmSameSpecimen(view.tagId, view.reuseSuspects.map((r) => r.id))}
        className="self-start rounded bg-teal-700 text-white px-3 py-1 font-semibold"
      >
        Same fish: confirm
      </button>
    </div>
  )
}

// ---- Page ------------------------------------------------------------------

function CountField({ view }: { view: SpecimenView }) {
  const [value, setValue] = useState(String(view.individualCount))
  useEffect(() => setValue(String(view.individualCount)), [view.individualCount])
  const save = () => {
    const n = parseInt(value, 10)
    if (n >= 1 && n !== view.individualCount) void setIndividualCount(view.tagId, n)
    else setValue(String(view.individualCount))
  }
  return (
    <label className="flex items-center justify-between gap-3 rounded-lg bg-sky-50 p-4 text-sm">
      <span>
        Individuals <span className="text-xs text-slate-600">(individualCount)</span>
        <span className="block text-xs text-slate-600">As collected, including any sorted out since.</span>
      </span>
      <input
        type="number"
        min={1}
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()}
        className="w-20 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 text-right"
      />
    </label>
  )
}

function VolumeField({ view, editable }: { view: SpecimenView; editable: boolean }) {
  const [entry, setEntry] = useState(() => fromMl(view.volumeMl))
  useEffect(() => setEntry(fromMl(view.volumeMl)), [view.volumeMl])
  const saved = fromMl(view.volumeMl)
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4 text-sm">
      <span className="text-slate-600">Volume filtered</span>
      {editable ? (
        <VolumeInput
          value={entry}
          onChange={setEntry}
          onLeave={() => {
            const ml = toMl(entry)
            if (ml !== undefined && ml !== view.volumeMl) void setVolume(view.tagId, ml).then(upload)
          }}
        />
      ) : (
        <span>{saved.text ? `${saved.text} ${saved.unit}` : 'Not recorded'}</span>
      )}
    </section>
  )
}

// ---- Rank and lots --------------------------------------------------------------

function KindField({ view, editable }: { view: SpecimenView; editable: boolean }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4 text-sm">
      {editable ? (
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(KIND_NAMES) as SpecimenKind[]).map((k) => (
            <button
              key={k}
              aria-pressed={view.kind === k}
              onClick={() => {
                setError(null)
                if (k !== view.kind) void setKind(view.tagId, k).catch((e) => setError(e instanceof Error ? e.message : String(e)))
              }}
              className={`rounded px-2 py-2 font-semibold ${view.kind === k ? 'bg-teal-700 text-white' : 'bg-white ring-1 ring-inset ring-slate-300 text-slate-600'}`}
            >
              {KIND_NAMES[k]}
            </button>
          ))}
        </div>
      ) : (
        <span className="font-semibold">{KIND_NAMES[view.kind]}</span>
      )}
      {error && <p className="text-red-700">{error}</p>}
    </section>
  )
}

/** A mixed lot's contents: species and counts. */
function CompositionEditor({ view, editable }: { view: SpecimenView; editable: boolean }) {
  const [parts, setParts] = useState<LotPart[]>(view.composition)
  const saved = JSON.stringify(view.composition)
  useEffect(() => setParts(JSON.parse(saved) as LotPart[]), [saved])
  const save = (next: LotPart[]) => {
    setParts(next)
    void setComposition(view.tagId, next)
  }
  const total = parts.reduce((n, p) => n + (p.count || 0), 0)
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-sky-50 p-4 text-sm">
      <h2 className="font-semibold">
        Mixed lot contents <span className="text-xs font-normal text-slate-600">({total} individuals)</span>
      </h2>
      {parts.map((p, i) => (
        <div key={i} className="flex items-start gap-2">
          {editable ? (
            <SpeciesInput
              value={p.name}
              taxon={p.taxon}
              onChange={(name, taxon) => {
                const next = parts.map((q, j) => (j === i ? { ...q, name, taxon } : q))
                if (taxon) save(next)
                else setParts(next)
              }}
              onBlur={() => save(parts)}
              className="rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2"
            />
          ) : (
            <span className="flex-1 italic">{p.name}</span>
          )}
          <input
            type="number"
            min={1}
            inputMode="numeric"
            value={p.count}
            disabled={!editable}
            onChange={(e) => setParts(parts.map((q, j) => (j === i ? { ...q, count: parseInt(e.target.value, 10) || 1 } : q)))}
            onBlur={() => save(parts)}
            className="w-20 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 text-right"
          />
          {editable && (
            <button onClick={() => save(parts.filter((_, j) => j !== i))} className="px-1 py-2 text-slate-600" aria-label="Remove">
              ✕
            </button>
          )}
        </div>
      ))}
      {editable && (
        <button onClick={() => setParts([...parts, { name: '', taxon: null, count: 1 }])} className="self-start rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-1.5">
          + Add species
        </button>
      )}
    </section>
  )
}

/** What was sorted out of a lot, and the lot something was sorted out of. */
function LotLinks({ view, editable }: { view: SpecimenView; editable: boolean }) {
  const sorted = useLiveQuery(() => sortedFrom(view.tagId), [view.tagId], [])
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const balance = lotBalance(view, sorted)
  const left = balance.remaining.reduce((n, r) => n + r, 0)
  return (
    <section className="flex flex-col gap-1 rounded-lg bg-sky-50 p-4 text-sm">
      {(view.kind !== 'individual' || sorted.length > 0) && (
        <div className="mb-2 border-b border-slate-200 pb-2">
          <h2 className="mb-1 font-semibold">
            Sorted out of this lot{' '}
            <span className="text-xs font-normal text-slate-600">
              ({balance.sortedOut} of {view.individualCount}, {left} left)
            </span>
          </h2>
          {sorted.map((s) => (
            <Link key={s.tagId} to={`/specimen/${s.tagId}`} className="flex gap-2">
              <span className="font-mono text-teal-700 underline">{formatTagId(s.tagId)}</span>
              <span className="truncate text-slate-600">
                {s.species ? <i>{s.species}</i> : KIND_NAMES[s.kind]}
                {s.individualCount > 1 && ` × ${s.individualCount}`}
              </span>
            </Link>
          ))}
          {balance.unmatched.length > 0 && (
            <p className="text-xs text-amber-800">
              {balance.unmatched.length} sorted out with a species that isn't on this lot's list, so not subtracted.
            </p>
          )}
          {balance.overdrawn && (
            <p className="text-xs text-amber-800">More were sorted out than this lot was recorded as holding. Check its count.</p>
          )}
          <p className="mt-1 text-xs text-slate-600">
            Give each sorted lot or individual its own tag, then set this lot as its source on its page.
          </p>
        </div>
      )}
      <span>
        Sorted out of lot{' '}
        {view.parentTagId ? (
          <>
            <Link to={`/specimen/${view.parentTagId}`} className="font-mono text-teal-700 underline">
              {formatTagId(view.parentTagId)}
            </Link>
            {editable && (
              <button onClick={() => void setParentLot(view.tagId, null)} className="ml-2 text-xs underline">
                Clear
              </button>
            )}
          </>
        ) : (
          <span className="text-slate-600">(none)</span>
        )}
      </span>
      {editable && !view.parentTagId && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const id = parseTagId(typed)
            if (!id) return setError('Not a valid tag number.')
            setParentLot(view.tagId, id).then(
              () => {
                setTyped('')
                setError(null)
              },
              (err) => setError(err instanceof Error ? err.message : String(err)),
            )
          }}
        >
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Source lot's tag, if any" autoCapitalize="characters" className="flex-1 rounded bg-white ring-1 ring-inset ring-slate-300 px-3 py-2 font-mono placeholder:font-sans placeholder:text-slate-500" />
          <button className="rounded bg-slate-200 px-3 py-2">Set</button>
        </form>
      )}
      {error && <p className="text-red-700">{error}</p>}
    </section>
  )
}

function CaptureRow({ r, userId }: { r: LocalRecord; userId: string | undefined }) {
  return (
    <li className="flex flex-col gap-0.5 border-t border-slate-200 py-2 first:border-0">
      <span>
        {new Date(r.capturedAt).toLocaleString()}{' '}
        <span className="text-xs text-slate-600">
          · <CollectorName id={r.collectorId} userId={userId} /> ·{' '}
          <span className="capitalize">{r.status}</span>
        </span>
      </span>
      <span className="font-mono text-xs text-slate-600">
        {r.lat.toFixed(6)}, {r.lng.toFixed(6)}{' '}
        {r.gpsAccuracyM != null ? `±${Math.round(r.gpsAccuracyM)} m` : ''}
        {r.locationAdjusted && ' (pin adjusted by hand)'}
      </span>
      {r.species && (
        <span className="text-xs text-slate-600">
          Identified as <i>{r.species}</i>
        </span>
      )}
      {r.notes && <span className="text-xs text-slate-700">{r.notes}</span>}
    </li>
  )
}

/** Old /record/:id links open the capture's specimen. */
export function RecordRedirect() {
  const { id } = useParams<{ id: string }>()
  const record = useLiveQuery(async () => (id ? ((await db.records.get(id)) ?? null) : null), [id])
  if (record === undefined) return null
  return <Navigate to={record ? `/specimen/${record.tagId}` : '/'} replace />
}

export default function SpecimenPage() {
  const { tagId } = useParams<{ tagId: string }>()
  const { session } = useAuth()
  const userId = session?.user.id
  const [params] = useSearchParams()
  const scanId = params.get('scan')
  const navigate = useNavigate()
  const orgs = useLiveQuery(() => cachedMemberships(), [], [])
  const data = useLiveQuery(async () => {
    if (!tagId) return null
    const captures = (await db.records.where('tagId').equals(tagId).toArray()).filter(
      (r) => r.status !== 'draft',
    )
    if (!captures.length) return null
    const view = specimenView(captures, await db.specimens.get(tagId))
    const photos = await db.photos.where('recordId').anyOf(captures.map((r) => r.id)).toArray()
    const subsamples = await db.subsamples.where('parentTagId').equals(tagId).sortBy('collectedAt')
    // A specimen sorted out of a lot was collected with the lot; its own first
    // capture is when it was sorted.
    const history = locationHistory(captures, await db.scans.where('tagId').equals(tagId).toArray()).map((h) =>
      view.parentTagId && h.kind === 'collected' ? { ...h, kind: 'capture' as const } : h,
    )
    const origin = await collectingOrigin(view)
    return { view, origin, photos, subsamples, history }
  }, [tagId])

  if (data === undefined) return null
  if (!data) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-3">
        <p className="text-slate-600">Specimen not found on this device.</p>
        <Link to="/" className="text-teal-700 underline">
          Home
        </Link>
      </div>
    )
  }
  const { view, origin, photos, subsamples, history } = data
  const editable = canEdit(view.custody, userId, orgs ?? [])
  const failed = view.captures.filter((r) => r.status === 'error')
  const myFirst = view.captures.find((r) => r.collectorId === userId)

  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Link to="/" className="text-sm text-slate-600 underline">
          ← Home
        </Link>
        <span className="font-mono text-lg font-bold">{formatTagId(view.tagId)}</span>
      </header>

      {failed.map((r) => (
        <div key={r.id} className="rounded-lg bg-red-100 p-4 text-sm">
          <p className="font-semibold text-red-700">Upload failed</p>
          <p className="mt-1 text-red-800">{r.lastError}</p>
          <button
            onClick={() => void syncEngine.retryRecord(r.id).then(kick)}
            className="mt-3 rounded bg-red-700 text-white px-3 py-1.5 font-semibold"
          >
            Retry upload
          </button>
        </div>
      ))}

      {scanId && (
        <ScanBanner scanId={scanId} onDifferentFish={() => navigate(`/s/${view.tagId}?photos=1`, { replace: true })} />
      )}

      {editable && view.reuseSuspects.length > 0 && <TagReuse view={view} />}
      {editable && view.disagreement && <Disagreement view={view} userId={userId} />}

      <KindField view={view} editable={editable} />
      {view.kind === 'edna_filter' ? (
        <VolumeField view={view} editable={editable} />
      ) : view.kind === 'mixed_lot' ? (
        <CompositionEditor view={view} editable={editable} />
      ) : (
        <>
          <SpeciesField view={view} userId={userId} editable={editable} />
          {view.kind === 'individual' ? null : editable ? (
            <CountField view={view} />
          ) : (
            <p className="rounded-lg bg-sky-50 p-4 text-sm">Individuals: {view.individualCount}</p>
          )}
        </>
      )}

      <div className="grid grid-cols-2 gap-2">
        {photos.map((p) => (
          <Photo key={p.id} photo={p} />
        ))}
      </div>

      {origin.known ? (
        <>
          <LocationPicker
            key={origin.tagId}
            value={{ lat: origin.first.lat, lng: origin.first.lng }}
            accuracyM={origin.first.gpsAccuracyM}
            onChange={() => {}}
            readOnly
            className="h-64 overflow-hidden rounded-lg"
          />
          {origin.tagId !== view.tagId && (
            <p className="text-xs text-slate-600">
              Collected {new Date(origin.first.capturedAt).toLocaleDateString()} with lot{' '}
              <span className="font-mono">{formatTagId(origin.tagId)}</span>. The map shows where the lot was collected.
            </p>
          )}
        </>
      ) : (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          Collecting place unknown:{' '}
          {origin.reason === 'loop' ? 'the source lots form a loop at' : 'this device has no record of source lot'}{' '}
          <span className="font-mono">{formatTagId(origin.tagId)}</span>.
        </p>
      )}

      {editable && (
        <Link to={`/s/${view.tagId}?photos=1`} className="rounded-lg bg-white ring-1 ring-inset ring-slate-300 px-4 py-3 text-center text-sm font-semibold">
          Add photos
        </Link>
      )}

      <StorageLine tagId={view.tagId} />

      {view.kind !== 'edna_filter' && <LotLinks view={view} editable={editable} />}

      {myFirst && view.kind !== 'edna_filter' && <InatRecordPanel record={myFirst} />}

      <LocationHistory history={history} userId={userId} />

      <CustodyPanel tagId={view.tagId} custody={view.custody} userId={userId} />

      <section className="rounded-lg bg-sky-50 p-4 text-sm">
        <h2 className="mb-1 font-semibold">
          Subsamples <span className="text-xs font-normal text-slate-600">({subsamples.length})</span>
        </h2>
        <ul>
          {subsamples.map((s) => (
            <li key={s.tagId} className="flex items-center justify-between border-t border-slate-200 py-2 first:border-0">
              <Link to={`/subsample/${s.tagId}`} className="font-mono text-teal-700 underline">
                {formatTagId(s.tagId)}
              </Link>
              <span className="text-slate-600">
                {describeSubsample(s)}
                {s.status !== 'synced' && ' · not uploaded'}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-slate-600">
          To add one, scan an unused tag (e.g. on a 2 mL tube) and choose Subsample.
        </p>
      </section>

      <section className="rounded-lg bg-sky-50 p-4 text-sm">
        <h2 className="mb-1 font-semibold">
          Captures <span className="text-xs font-normal text-slate-600">({view.captures.length})</span>
        </h2>
        <ul>
          {view.captures.map((r) => (
            <CaptureRow key={r.id} r={r} userId={userId} />
          ))}
        </ul>
      </section>
    </div>
  )
}
