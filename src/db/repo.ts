import { db } from './db'
import { WEEKS_PER_MESO, type Day, type Exercise, type Week, type WeightUnit } from '../domain/types'
import { DAY_NAMES, parseIso, dayOfWeekMon0, isoLocalDate, mondayOf } from '../domain/dates'
import { generateNextWeek, rolloverPlan } from '../domain/rollover'
import { parseTarget } from '../domain/target'
import { carriedWeight } from '../domain/weight'

/** 2 added weight units. Bumped so an older app rejects these backups instead of reading lbs as kg. */
export const EXPORT_VERSION = 2
const IMPORTABLE_VERSIONS = [1, 2]

function blankWeek(today: Date): Week {
  const startDate = mondayOf(today)
  const now = Date.now()
  return {
    id: startDate,
    startDate,
    mesoNumber: 1,
    weekNumber: 1,
    prevWeekId: null,
    days: DAY_NAMES.map((_, dayOfWeek) => ({ dayOfWeek, split: '', exercises: [] })),
    createdAt: now,
    updatedAt: now,
  }
}

/** Create a first editable week atomically, including when two tabs open together. */
export async function ensureFirstWeek(today: Date): Promise<void> {
  await db.transaction('rw', db.weeks, async () => {
    if (await db.weeks.count() === 0) await db.weeks.add(blankWeek(today))
  })
}

/** Generate the current week if we're on/after Sunday. `add` (not `put`) makes
 *  concurrent callers harmless. Single call = single jump across gaps. */
export async function ensureRolledOver(today: Date): Promise<string | null> {
  const latest = await db.weeks.orderBy('id').last()
  if (!latest) return null
  const target = rolloverPlan(latest.id, today)
  if (!target) return null
  const next = generateNextWeek(latest, target, Date.now())
  try {
    await db.weeks.add(next)
    return next.id
  } catch (e) {
    if (e instanceof Error && e.name === 'ConstraintError') return null
    throw e
  }
}

// ---------- targeted mutations (never write stale whole-doc snapshots) ----------

const MAX_REP = 99

function clampRep(v: number): number {
  return Math.max(0, Math.min(MAX_REP, Math.round(v)))
}

async function withWeek(weekId: string, mutate: (w: Week) => void): Promise<void> {
  await db.transaction('rw', db.weeks, async () => {
    const w = await db.weeks.get(weekId)
    if (!w) throw new Error(`week ${weekId} not found`)
    mutate(w)
    w.updatedAt = Date.now()
    await db.weeks.put(w)
  })
}

function findEx(w: Week, exerciseId: string): Exercise {
  for (const day of w.days) {
    const ex = day.exercises.find((e) => e.id === exerciseId)
    if (ex) return ex
  }
  throw new Error(`exercise ${exerciseId} not found in week ${w.id}`)
}

function findDay(w: Week, dayOfWeek: number): Day {
  const day = w.days.find((d) => d.dayOfWeek === dayOfWeek)
  if (!day) throw new Error(`day ${dayOfWeek} not found in week ${w.id}`)
  return day
}

export const setRep = (weekId: string, exerciseId: string, setIdx: number, value: number | null) =>
  withWeek(weekId, (w) => {
    const ex = findEx(w, exerciseId)
    while (ex.setReps.length <= setIdx) ex.setReps.push(null)
    ex.setReps[setIdx] = value == null ? null : clampRep(value)
  })

/** Capped at the parsed target's set count (8 when unparseable). */
export const addSetSlot = (weekId: string, exerciseId: string) =>
  withWeek(weekId, (w) => {
    const ex = findEx(w, exerciseId)
    const cap = parseTarget(ex.description)?.sets ?? 8
    if (ex.setReps.length < cap) ex.setReps.push(null)
  })

/** Removes the last set row (minimum 1 row — delete the exercise instead). */
export const removeSetSlot = (weekId: string, exerciseId: string) =>
  withWeek(weekId, (w) => {
    const ex = findEx(w, exerciseId)
    if (ex.setReps.length > 1) ex.setReps.pop()
  })

export const setWeightText = (weekId: string, exerciseId: string, text: string, unit: WeightUnit) =>
  withWeek(weekId, (w) => {
    const ex = findEx(w, exerciseId)
    ex.weightText = text
    ex.weightUnit = unit
  })

export const setExerciseName = (weekId: string, exerciseId: string, name: string) =>
  withWeek(weekId, (w) => {
    findEx(w, exerciseId).name = name
  })

/** Description edits reconcile setReps: grow with nulls, trim only trailing nulls. */
export const setExerciseDescription = (weekId: string, exerciseId: string, description: string) =>
  withWeek(weekId, (w) => {
    const ex = findEx(w, exerciseId)
    ex.description = description
    const t = parseTarget(description)
    if (t) {
      while (ex.setReps.length < t.sets) ex.setReps.push(null)
      while (ex.setReps.length > t.sets && ex.setReps[ex.setReps.length - 1] == null) ex.setReps.pop()
    }
  })

export const addExercise = (weekId: string, dayOfWeek: number, name: string, description: string) =>
  withWeek(weekId, (w) => {
    findDay(w, dayOfWeek).exercises.push({
      id: crypto.randomUUID(),
      sourceId: null,
      name,
      description,
      setReps: new Array<number | null>(Math.max(parseTarget(description)?.sets ?? 3, 1)).fill(null),
      weightText: '',
      prevWeightText: '',
    })
  })

export const removeExercise = (weekId: string, exerciseId: string) =>
  withWeek(weekId, (w) => {
    for (const day of w.days) {
      const i = day.exercises.findIndex((e) => e.id === exerciseId)
      if (i !== -1) {
        day.exercises.splice(i, 1)
        return
      }
    }
  })

export const setExerciseOrder = (weekId: string, dayOfWeek: number, orderedIds: string[]) =>
  withWeek(weekId, (w) => {
    const day = findDay(w, dayOfWeek)
    const byId = new Map(day.exercises.map((e) => [e.id, e]))
    if (orderedIds.length !== day.exercises.length || orderedIds.some((id) => !byId.has(id))) return
    day.exercises = orderedIds.map((id) => byId.get(id)!)
  })

export const setSplit = (weekId: string, dayOfWeek: number, split: string) =>
  withWeek(weekId, (w) => {
    findDay(w, dayOfWeek).split = split
  })

/** Appends clones to the target day in plan order (day, then position) regardless of
 *  the order ids are passed in. Copies never carry logged data; the source's weight
 *  becomes the clone's prev-weight hint (same rule as week generation). */
export const copyExercisesToDay = (weekId: string, exerciseIds: string[], targetDayOfWeek: number) =>
  withWeek(weekId, (w) => {
    const wanted = new Set(exerciseIds)
    const clones: Exercise[] = []
    for (const day of w.days) {
      for (const ex of day.exercises) {
        if (!wanted.has(ex.id)) continue
        clones.push({
          id: crypto.randomUUID(),
          sourceId: null,
          name: ex.name,
          description: ex.description,
          setReps: new Array<number | null>(Math.max(ex.setReps.length, 1)).fill(null),
          weightText: '',
          ...carriedWeight(ex),
        })
      }
    }
    findDay(w, targetDayOfWeek).exercises.push(...clones)
  })

/** Appends the exercises themselves (logged data travels) to the target day,
 *  in plan order regardless of the order ids are passed in. */
export const moveExercisesToDay = (weekId: string, exerciseIds: string[], targetDayOfWeek: number) =>
  withWeek(weekId, (w) => {
    const wanted = new Set(exerciseIds)
    const moved: Exercise[] = []
    for (const day of w.days) {
      const keep: Exercise[] = []
      for (const ex of day.exercises) (wanted.has(ex.id) ? moved : keep).push(ex)
      day.exercises = keep
    }
    findDay(w, targetDayOfWeek).exercises.push(...moved)
  })

// ---------- export / import / reset ----------

export interface ExportData {
  version: number
  exportedAtMs: number
  weeks: Week[]
}

export async function exportData(): Promise<ExportData> {
  const weeks = await db.weeks.orderBy('id').toArray()
  return { version: EXPORT_VERSION, exportedAtMs: Date.now(), weeks }
}

export async function markExported(): Promise<void> {
  await db.meta.put({ key: 'lastExportAtMs', value: Date.now() })
}

export async function getLastExportAt(): Promise<number | null> {
  const row = await db.meta.get('lastExportAtMs')
  return typeof row?.value === 'number' ? row.value : null
}

/** Checked before parsing, for both file import and Drive restore. */
export const MAX_BACKUP_BYTES = 20 * 1024 * 1024
const MAX_TEXT = 2000
const MAX_EXERCISES_PER_DAY = 100
const MAX_SETS = 50
/** a future timestamp would become the backup baseline and mask later edits */
const CLOCK_SKEW_MS = 24 * 3600 * 1000

/**
 * Throws with a human-readable message on any structural problem. Returns fresh
 * objects built from known fields only — nothing else from the file is kept.
 */
export function validateImport(data: unknown): Week[] {
  function fail(msg: string): never {
    throw new Error(`invalid backup: ${msg}`)
  }
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  const isIsoDate = (v: unknown): v is string =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && isoLocalDate(parseIso(v)) === v
  const maxTs = Date.now() + CLOCK_SKEW_MS
  const ts = (v: unknown, what: string): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= maxTs ? v : fail(`bad ${what}`)
  const text = (v: unknown, what: string): string =>
    typeof v === 'string' && v.length <= MAX_TEXT ? v : fail(`bad ${what}`)
  // absent (version 1 backups, pre-unit records) stays absent and reads as kg
  const unit = (v: unknown, what: string): { [k: string]: WeightUnit } =>
    v === undefined ? {} : v === 'kg' || v === 'lb' ? { [what]: v } : fail(`bad ${what}`)

  if (!isObj(data)) fail('not an object')
  if (!IMPORTABLE_VERSIONS.includes(data.version as number)) fail(`unsupported version ${String(data.version)}`)
  if (!Array.isArray(data.weeks) || data.weeks.length === 0) fail('no weeks')
  ts(data.exportedAtMs, 'exportedAtMs')
  const weekIds = new Set<string>()
  return data.weeks.map((w: unknown): Week => {
    if (!isObj(w) || !isIsoDate(w.id)) fail(`bad week id ${String(isObj(w) ? w.id : w)}`)
    const id = w.id
    if (weekIds.has(id)) fail(`duplicate week ${id}`)
    weekIds.add(id)
    if (w.startDate !== id) fail(`week ${id}: startDate mismatch`)
    if (dayOfWeekMon0(parseIso(id)) !== 0) fail(`week ${id} does not start on a Monday`)
    const { mesoNumber, weekNumber } = w
    if (typeof mesoNumber !== 'number' || !Number.isInteger(mesoNumber) || mesoNumber < 0 || mesoNumber > 9999)
      fail(`week ${id}: bad meso number`)
    if (typeof weekNumber !== 'number' || !Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > WEEKS_PER_MESO)
      fail(`week ${id}: bad week number`)
    const prevWeekId =
      w.prevWeekId === null ? null : isIsoDate(w.prevWeekId) && w.prevWeekId < id ? w.prevWeekId : fail(`week ${id}: bad prevWeekId`)
    if (!Array.isArray(w.days) || w.days.length !== 7) fail(`week ${id}: needs exactly 7 days`)
    const exIds = new Set<string>()
    const days = w.days.map((day: unknown, i): Day => {
      // TodayScreen indexes days by position, so order matters, not just coverage
      if (!isObj(day) || day.dayOfWeek !== i) fail(`week ${id}: days must be Mon–Sun in order`)
      if (!Array.isArray(day.exercises) || day.exercises.length > MAX_EXERCISES_PER_DAY)
        fail(`week ${id}: malformed day`)
      return {
        dayOfWeek: i,
        split: text(day.split, `week ${id}: split`),
        exercises: day.exercises.map((ex: unknown): Exercise => {
          if (!isObj(ex)) fail(`week ${id}: malformed exercise`)
          const exId = text(ex.id, `week ${id}: exercise id`)
          if (!exId || exIds.has(exId)) fail(`week ${id}: missing or duplicate exercise id`)
          exIds.add(exId)
          if (ex.sourceId !== null && typeof ex.sourceId !== 'string') fail(`week ${id}: bad sourceId`)
          if (!Array.isArray(ex.setReps) || ex.setReps.length > MAX_SETS) fail(`week ${id}: malformed setReps`)
          return {
            id: exId,
            sourceId: ex.sourceId === null ? null : text(ex.sourceId, `week ${id}: sourceId`),
            name: text(ex.name, `week ${id}: exercise name`),
            description: text(ex.description, `week ${id}: exercise description`),
            setReps: ex.setReps.map((r: unknown) =>
              r === null || (typeof r === 'number' && Number.isInteger(r) && r >= 0 && r <= MAX_REP)
                ? r
                : fail(`week ${id}: bad rep value ${String(r)}`),
            ),
            weightText: text(ex.weightText, `week ${id}: exercise weights`),
            ...unit(ex.weightUnit, 'weightUnit'),
            prevWeightText: text(ex.prevWeightText, `week ${id}: exercise weights`),
            ...unit(ex.prevWeightUnit, 'prevWeightUnit'),
          }
        }),
      }
    })
    return {
      id,
      startDate: id,
      mesoNumber,
      weekNumber,
      prevWeekId,
      days,
      createdAt: ts(w.createdAt, `week ${id}: createdAt`),
      updatedAt: ts(w.updatedAt, `week ${id}: updatedAt`),
    }
  })
}

/** Atomic replace-all. Callers must flush pending edits and back up first. */
export async function importData(weeks: Week[]): Promise<void> {
  await db.transaction('rw', db.weeks, async () => {
    await db.weeks.clear()
    await db.weeks.bulkAdd(weeks)
  })
}

export async function resetWorkouts(today: Date): Promise<void> {
  await importData([blankWeek(today)])
}
