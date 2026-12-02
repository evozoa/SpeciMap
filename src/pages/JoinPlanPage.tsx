import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { stashResumePath } from '../auth/resume'
import { joinPlan } from '../plans/api'

/** /plan/:id/join#code, a plan's invitation link. */
export default function JoinPlanPage() {
  const { id } = useParams<{ id: string }>()
  const code = useLocation().hash.slice(1)
  const { session, loading } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (loading || !session || !id || !code) return
    joinPlan(id, code).then(
      (res) => {
        if (res === 'member') navigate(`/plan/${id}`, { replace: true })
        else setError(res === 'bad_code' ? 'This invitation no longer works. Ask for the current one.' : 'This plan has been deleted.')
      },
      () => setError('Joining a plan needs an internet connection.'),
    )
  }, [loading, session, id, code, navigate, attempt])

  if (!loading && !session) {
    stashResumePath(`/plan/${id}/join#${code}`)
    return <Navigate to="/auth" replace />
  }
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center text-slate-600">
      <p>{!code ? 'This link is incomplete. Ask for it again.' : (error ?? 'Joining…')}</p>
      {error && (
        <button
          onClick={() => {
            setError(null)
            setAttempt(attempt + 1)
          }}
          className="text-teal-700 underline"
        >
          Try again
        </button>
      )}
      {error && (
        <Link to="/" className="text-teal-700 underline">
          Events
        </Link>
      )}
    </div>
  )
}
