import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { db } from '../db/schema'
import { openFieldSheet } from '../events/store'
import { getPrefs } from '../lib/prefs'
import { formatTagId, parseTagId } from '../lib/tagid'
import { sheetInfo, type SheetInfo } from '../outings/api'
import { getActiveOuting, startJoining } from '../outings/store'
import { eventSync, syncAll } from '../sync/triggers'
import { tagRole } from '../tags/rank'

type View = { at: 'opening' } | { at: 'printed'; by: string } | { at: 'unknown' } | { at: 'teammate' } | { at: 'closed' } | { at: 'missing' } | { at: 'join'; info: SheetInfo }

/** With a weak signal, ask the user rather than keep them waiting. */
const LOOKUP_MS = 6000

const primary = 'rounded-lg bg-teal-700 px-4 py-3 font-semibold text-white'
const secondary = 'rounded-lg bg-white px-4 py-3 font-semibold ring-1 ring-inset ring-slate-300'

/**
 * /e/:tagId, the URL in a field sheet's QR code: opens or starts the user's
 * event, or offers the shared event a teammate's sheet belongs to.
 */
export default function FieldSheetScan() {
  const { tagId: raw } = useParams<{ tagId: string }>()
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const tagId = parseTagId(raw ?? '')
  const userId = session?.user.id
  const [view, setView] = useState<View>({ at: 'opening' })
  const [error, setError] = useState<string | null>(null)

  const open = useCallback(async () => {
    if (!tagId || !userId) return
    const [{ recordedBy }, { fieldNumberPrefix }] = await Promise.all([getPrefs('exportPrefs'), getPrefs('collectorPrefs')])
    const outing = await getActiveOuting()
    const e = await openFieldSheet({ tagId, userId, recordedBy, fieldNumberPrefix, outingId: outing?.id })
    void eventSync.kick()
    navigate(`/event/${e.id}`, { replace: true })
  }, [tagId, userId, navigate])

  useEffect(() => {
    if (loading || !userId || !tagId) return
    let live = true
    const show = (v: View) => live && setView(v)
    void (async () => {
      try {
        const role = await tagRole(tagId)
        if (!live) return
        if (role === 'event') return await open()
        if (role) return navigate(`/s/${tagId}`, { replace: true })
        const info = navigator.onLine
          ? await Promise.race([sheetInfo(tagId), new Promise<null>((r) => setTimeout(() => r(null), LOOKUP_MS))]).catch(() => null)
          : null
        if (!live) return
        if (!info) return show({ at: 'unknown' })
        if (info.state === 'free') return info.printed_by ? show({ at: 'printed', by: info.printed_by }) : await open()
        if (info.state === 'other') return navigate(`/s/${tagId}`, { replace: true })
        if (info.state === 'readable') {
          // Ours from another phone, or a teammate's: fetch it, never start it again.
          await syncAll()
          if (!live) return
          return (await db.events.get(tagId)) ? await open() : show({ at: 'missing' })
        }
        show(info.state === 'closed' ? { at: 'closed' } : { at: 'join', info })
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      live = false
    }
  }, [loading, userId, tagId, navigate, open])

  async function join(info: SheetInfo) {
    await startJoining({ id: info.event_id!, code: null, sheet: tagId! })
    if (navigator.onLine) void syncAll()
    navigate(`/event/${info.event_id}`, { replace: true })
  }
  const run = (work: () => Promise<void>) => () => void work().catch((e) => setError(e instanceof Error ? e.message : String(e)))

  if (!tagId) return <Navigate to={`/s/${raw ?? ''}`} replace />
  if (!loading && !session) {
    stashResumePath(`/e/${tagId}`)
    return <Navigate to="/auth" replace />
  }
  if (error || view.at === 'opening') {
    return <div className="flex min-h-full items-center justify-center p-6 text-slate-600">{error ?? 'Opening field sheet…'}</div>
  }

  const home = (
    <Link to="/" className={secondary}>
      {view.at === 'join' ? 'Not now' : 'Events'}
    </Link>
  )
  const page = (title: string, children: ReactNode) => (
    <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-4 p-6 text-center">
      <p className="font-mono text-sm text-slate-600">{formatTagId(tagId)}</p>
      <h1 className="text-xl font-bold">{title}</h1>
      {children}
    </div>
  )

  if (view.at === 'join') {
    const { info } = view
    const asked = info.state === 'requested'
    return page(
      asked ? 'Waiting to be added' : `Join ${info.holder}'s shared event?`,
      <>
        <p className="text-slate-600">
          This is {info.holder}'s field sheet, from a shared event started {new Date(info.started!).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.{' '}
          {asked ? `${info.owner} has not answered your request yet.` : `${info.owner} will be asked to add you.`}
        </p>
        <p className="text-sm text-slate-600">
          You keep your own field notes, and can start collecting now. Once you are added, the team sees your notes and specimens, and you see theirs.
        </p>
        <button onClick={run(() => join(info))} className={primary}>
          {asked ? 'Open the event' : 'Ask to join'}
        </button>
        {home}
      </>,
    )
  }
  if (view.at === 'printed') {
    return page(
      `${view.by} printed this field sheet`,
      <>
        <p className="rounded-lg bg-amber-100 p-4 text-amber-900">
          It is blank in SpeciMap, but {view.by} may be planning to use it, or may have written on it without scanning it. If you use it, it becomes the record of your field notes and {view.by} can't use it.
        </p>
        <Link to="/" className={primary}>
          Don't use it
        </Link>
        <button onClick={run(open)} className={secondary}>
          They gave it to me: start my field notes
        </button>
      </>,
    )
  }
  if (view.at === 'unknown') {
    return page(
      'Whose field sheet is this?',
      <>
        <p className="text-slate-600">SpeciMap can't check without a better signal. Use only a sheet you printed or were given: if it is already someone's, your notes won't upload.</p>
        <button onClick={run(open)} className={primary}>
          Mine: start my field notes
        </button>
        <button onClick={() => setView({ at: 'teammate' })} className={secondary}>
          A teammate's
        </button>
      </>,
    )
  }
  if (view.at === 'teammate') {
    return page(
      'Join from their phone',
      <>
        <p className="text-slate-600">
          Without signal, scan the QR code on a teammate's phone instead: they open the shared event and tap "Show the QR code to join". Or scan this sheet again when you have signal.
        </p>
        {home}
      </>,
    )
  }
  if (view.at === 'missing') {
    return page(
      'Not on this phone yet',
      <>
        <p className="text-slate-600">This sheet's field notes exist but could not be downloaded. Try again when the signal is better.</p>
        {home}
      </>,
    )
  }
  return page(
    "This is someone else's field sheet",
    <>
      <p className="text-slate-600">
        There is no shared event you can join from it. To work together, ask them to show you the QR code of their shared event. For your own notes, use a new sheet.
      </p>
      {home}
    </>,
  )
}
