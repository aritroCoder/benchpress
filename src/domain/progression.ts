import type { Exercise, Week, WeightUnit } from './types'
import { parseTarget } from './target'
import { carriedWeight } from './weight'

export function normName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** True iff every prescribed set was logged at reps >= top of the target range. */
export function metProgression(description: string, setReps: (number | null)[]): boolean {
  const t = parseTarget(description)
  if (!t) return false
  for (let i = 0; i < t.sets; i++) {
    const r = setReps[i]
    if (r == null || r < t.repHigh) return false
  }
  return true
}

export interface BadgeInfo {
  /** matched a prev-week exercise (same name rule satisfied) */
  matched: boolean
  /** marked for progression: matched AND prev week met its own target */
  progress: boolean
  /** best-known previous weight for display ("last:") */
  lastWeightText: string
  /** unit of lastWeightText; absent = kg */
  lastWeightUnit?: WeightUnit
  /** previous week's logged reps (lineage or match), for per-set "last N" ghosts */
  lastReps: (number | null)[] | null
}

interface PrevEntry {
  ex: Exercise
  dayOfWeek: number
}

/** Earlier weeks following prevWeekId, newest first. */
export function prevChain(week: Week, weeks: Week[]): Week[] {
  const byId = new Map(weeks.map((w) => [w.id, w]))
  const chain: Week[] = []
  for (let w = week.prevWeekId ? byId.get(week.prevWeekId) : undefined; w && !chain.includes(w); ) {
    chain.push(w)
    w = w.prevWeekId ? byId.get(w.prevWeekId) : undefined
  }
  return chain
}

const logged = (ex: Exercise) => ex.setReps.some((r) => r != null)

/**
 * `chain` = earlier weeks, newest first (chain[0] is the previous week).
 * Reps/progress come from the last time the exercise was logged: a matched prev exercise
 * with no logged reps inherits its own badge against the week before it, recursively.
 *
 * One-to-one matching of this week's exercises against the previous week, in passes:
 *  1. sourceId lineage; name still equal → matched. Name changed → NOT matched
 *     (renamed = new exercise, per user rule) but lineage still supplies lastWeightText.
 *  2. Same-day-slot name match among unconsumed prev exercises (in order ≈ ordinal).
 *  3. Fallback: name unique among unconsumed prev AND unmatched current → matched.
 * Each prev exercise is consumed at most once.
 */
export function progressionBadges(week: Week, chain: Week[]): Map<string, BadgeInfo> {
  const prevWeek = chain[0] ?? null
  const result = new Map<string, BadgeInfo>()
  const current: { ex: Exercise; dayOfWeek: number }[] = []
  for (const day of week.days) for (const ex of day.exercises) current.push({ ex, dayOfWeek: day.dayOfWeek })

  if (!prevWeek) {
    for (const { ex } of current) {
      result.set(ex.id, {
        matched: false,
        progress: false,
        lastWeightText: ex.prevWeightText,
        lastWeightUnit: ex.prevWeightUnit,
        lastReps: null,
      })
    }
    return result
  }

  const prevById = new Map<string, PrevEntry>()
  const prevList: PrevEntry[] = []
  for (const day of prevWeek.days) {
    for (const ex of day.exercises) {
      const entry = { ex, dayOfWeek: day.dayOfWeek }
      prevById.set(ex.id, entry)
      prevList.push(entry)
    }
  }

  const consumed = new Set<string>()
  // ex.id → { prevEx (lineage or match, for weight display), matched }
  const resolution = new Map<string, { prevEx: Exercise; matched: boolean }>()

  // Pass 1: sourceId lineage
  for (const { ex } of current) {
    if (!ex.sourceId) continue
    const entry = prevById.get(ex.sourceId)
    if (!entry || consumed.has(ex.sourceId)) continue
    consumed.add(ex.sourceId)
    resolution.set(ex.id, { prevEx: entry.ex, matched: normName(entry.ex.name) === normName(ex.name) })
  }

  const unresolved = current.filter(({ ex }) => !resolution.has(ex.id))

  // Pass 2: same-day-slot name match
  for (const { ex, dayOfWeek } of unresolved) {
    if (resolution.has(ex.id)) continue
    const hit = prevList.find(
      (p) => !consumed.has(p.ex.id) && p.dayOfWeek === dayOfWeek && normName(p.ex.name) === normName(ex.name),
    )
    if (hit) {
      consumed.add(hit.ex.id)
      resolution.set(ex.id, { prevEx: hit.ex, matched: true })
    }
  }

  // Pass 3: week-unique fallback (unique among unconsumed prev AND unmatched current)
  const stillUnresolved = current.filter(({ ex }) => !resolution.has(ex.id))
  for (const { ex } of stillUnresolved) {
    if (resolution.has(ex.id)) continue
    const name = normName(ex.name)
    const currCount = stillUnresolved.filter((c) => !resolution.has(c.ex.id) && normName(c.ex.name) === name).length
    const prevMatches = prevList.filter((p) => !consumed.has(p.ex.id) && normName(p.ex.name) === name)
    if (currCount === 1 && prevMatches.length === 1) {
      consumed.add(prevMatches[0].ex.id)
      resolution.set(ex.id, { prevEx: prevMatches[0].ex, matched: true })
    }
  }

  let older: Map<string, BadgeInfo> | undefined
  for (const { ex } of current) {
    const r = resolution.get(ex.id)
    const prevEx = r?.prevEx
    const matched = r?.matched ?? false
    let progress = matched && prevEx != null && metProgression(prevEx.description, prevEx.setReps)
    let lastReps = prevEx ? prevEx.setReps : null
    if (prevEx && !logged(prevEx) && chain.length > 1) {
      older ??= progressionBadges(chain[0], chain.slice(1))
      const o = older.get(prevEx.id)
      if (o?.lastReps) {
        progress = matched && o.progress
        lastReps = o.lastReps
      }
    }
    const carried = prevEx ? carriedWeight(prevEx) : null
    const last = carried?.prevWeightText ? carried : ex
    result.set(ex.id, {
      matched,
      progress,
      lastWeightText: last.prevWeightText,
      lastWeightUnit: last.prevWeightUnit,
      lastReps,
    })
  }
  return result
}
