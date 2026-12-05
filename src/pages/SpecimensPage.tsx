import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useAuth } from '../auth/AuthProvider'
import { cachedMemberships, canEdit } from '../custody/api'
import { db, type LocalRecord } from '../db/schema'
import { needsNameCheck } from '../db/drafts'
import { buildSpecimens } from '../specimens/view'
import { usePhotoUrl } from '../lib/photoUrl'
import { formatTagId } from '../lib/tagid'

const STATUS_CHIP: Record<LocalRecord['status'], { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'bg-slate-500 text-white' },
  queued: { label: 'Queued', cls: 'bg-amber-700 text-white' },
  syncing: { label: 'Syncing…', cls: 'bg-sky-700 text-white' },
  synced: { label: 'Synced', cls: 'bg-teal-700 text-white' },
  error: { label: 'Needs attention', cls: 'bg-red-700 text-white' },
}

function Thumb({ recordId }: { recordId: string }) {
  const photo = useLiveQuery(
    () => db.photos.where('recordId').equals(recordId).first(),
    [recordId],
  )
  const url = usePhotoUrl(photo)
  return url ? (
    <img src={url} className="h-14 w-14 rounded object-cover" />
  ) : (
    <div className="h-14 w-14 rounded bg-white ring-1 ring-inset ring-slate-300" />
  )
}

const PAGE = 50

/** /specimens: everything on this phone, newest first. */
export default function SpecimensPage() {
  const [shown, setShown] = useState(PAGE)
  const all = useLiveQuery(async () => buildSpecimens(await db.records.toArray(), await db.specimens.toArray()), [])
  const userId = useAuth().session?.user.id
  const me = useLiveQuery(async () => (userId ? { userId, orgs: await cachedMemberships() } : null), [userId])
  const specimens = all?.slice(0, shown)
  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Link to="/" className="text-sm text-slate-600 underline">
          ← Events
        </Link>
        <h1 className="text-xl font-bold">Specimens</h1>
      </header>
      <section className="flex flex-col gap-2">
        {specimens?.length === 0 && (
          <p className="text-sm text-slate-600">Nothing recorded yet.</p>
        )}
        {specimens?.map((v) => {
          const chip = STATUS_CHIP[v.status]
          const r = v.identification ?? v.first
          const shared = v.captures.some((c) => c.inat?.status === 'shared')
          return (
            <Link
              key={v.tagId}
              to={`/specimen/${v.tagId}`}
              className="flex items-center gap-3 rounded-lg bg-sky-50 p-3"
            >
              <Thumb recordId={v.first.id} />
              <div className="min-w-0 flex-1">
                <div className="font-mono font-semibold">
                  {formatTagId(r.tagId)}
                </div>
                {v.kind === 'edna_filter' ? (
                  <div className="text-sm text-slate-800">eDNA filter</div>
                ) : v.kind === 'mixed_lot' ? (
                  <div className="truncate text-sm text-slate-800">
                    Mixed lot
                    {v.composition.length > 0 && (
                      <span className="italic text-slate-600"> · {v.composition.map((p) => p.name).join(', ')}</span>
                    )}
                  </div>
                ) : v.species ? (
                  <div className="truncate text-sm italic text-slate-800">
                    {v.species}
                    {v.individualCount > 1 && (
                      <span className="not-italic text-slate-600"> × {v.individualCount}</span>
                    )}
                  </div>
                ) : (
                  <div className="text-sm text-slate-500">No species yet</div>
                )}
                <div className="text-xs text-slate-600">
                  {new Date(v.first.capturedAt).toLocaleString()}
                  {v.captures.length > 1 && ` · ${v.captures.length} captures`}
                </div>
              </div>
              {me && !canEdit(v.custody, me.userId, me.orgs) && (
                <span className="rounded-full bg-slate-200 px-2 py-1 text-xs" title="Someone else holds it">
                  View only
                </span>
              )}
              {v.reuseSuspects.length > 0 && (
                <span className="rounded-full bg-red-700 text-white px-2 py-1 text-xs" title="Possible tag reuse">
                  Check tag
                </span>
              )}
              {v.disagreement && (
                <span className="rounded-full bg-amber-700 text-white px-2 py-1 text-xs" title="Identifications disagree">
                  IDs differ
                </span>
              )}
              {needsNameCheck(r) && (
                <span className="rounded-full bg-amber-700 text-white px-2 py-1 text-xs" title="Confirm the species name">
                  Check name
                </span>
              )}
              {shared && (
                <span className="rounded-full bg-slate-200 px-2 py-1 text-xs" title="Shared to iNaturalist">
                  iNat
                </span>
              )}
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${chip.cls}`}
              >
                {chip.label}
              </span>
            </Link>
          )
        })}
        {all && all.length > shown && (
          <button onClick={() => setShown(shown + PAGE)} className="rounded-lg bg-white ring-1 ring-inset ring-slate-300 px-4 py-3 text-sm">
            Show more ({all.length - shown} left)
          </button>
        )}
      </section>
    </div>
  )
}
