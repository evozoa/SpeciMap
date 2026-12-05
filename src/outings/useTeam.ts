import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { buildSpecimens } from '../specimens/view'
import { teamSpecies } from './list'

/** An outing's people, field notes and specimens, as last synced to this phone. */
export function useTeam(outingId: string | undefined, userId: string | undefined) {
  return useLiveQuery(async () => {
    if (!outingId) return null
    const people = await db.outingPeople.where('eventId').equals(outingId).toArray()
    const notes = (await db.events.toArray()).filter((e) => e.parentEventId === outingId)
    const captures = await db.records.where('eventId').anyOf([outingId, ...notes.map((e) => e.id)]).toArray()
    const tags = [...new Set(captures.map((c) => c.tagId))]
    const specimens = buildSpecimens(
      await db.records.where('tagId').anyOf(tags).toArray(),
      (await db.specimens.bulkGet(tags)).filter((s) => !!s),
    )
    const nameOf = (id: string) => (id === userId ? 'You' : people.find((p) => p.userId === id)?.name || 'A teammate')
    const updated = (await db.meta.get('lastTeamPull'))?.value as string | undefined
    return { people, notes, captures, specimens, species: teamSpecies(specimens, nameOf), nameOf, updated: updated ?? null }
  }, [outingId, userId])
}
