import { useEffect } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { startJoining } from '../outings/store'
import { syncAll } from '../sync/triggers'

/** /join/:id#code, the URL in a shared event's QR code. */
export default function JoinPage() {
  const { id } = useParams<{ id: string }>()
  const code = useLocation().hash.slice(1)
  const { session, loading } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (loading || !session || !id || !code) return
    void startJoining({ id, code }).then(() => {
      if (navigator.onLine) void syncAll()
      navigate(`/event/${id}`, { replace: true })
    })
  }, [loading, session, id, code, navigate])

  if (!id || !code) {
    return (
      <div className="flex min-h-full items-center justify-center p-6 text-center text-slate-600">
        This link is incomplete. Scan the QR code on your teammate's phone again.
      </div>
    )
  }
  if (!loading && !session) {
    stashResumePath(`/join/${id}#${code}`)
    return <Navigate to="/auth" replace />
  }
  return <div className="flex min-h-full items-center justify-center p-6 text-slate-600">Joining…</div>
}
