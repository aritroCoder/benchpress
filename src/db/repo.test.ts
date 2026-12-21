import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import seedData from '../seed/seed.json'
import {
  addExercise,
  copyExercisesToDay,
  ensureRolledOver,
  ensureFirstWeek,
  exportData,
  importData,
  moveExercisesToDay,
  removeExercise,
  resetWorkouts,
  setExerciseDescription,
  setExerciseOrder,
  setRep,
  setWeightText,
  validateImport,
} from './repo'

beforeEach(async () => {
  await db.delete()
  await db.open()
})

describe('boot flow', () => {
  it('starts with one blank, editable week when two tabs open together', async () => {
    const today = new Date(2026, 6, 15)
    await Promise.all([ensureFirstWeek(today), ensureFirstWeek(today)])
    await ensureRolledOver(today)
    const weeks = await db.weeks.toArray()
    expect(weeks).toHaveLength(1)
    expect(weeks[0]).toMatchObject({
      id: '2026-07-13',
      mesoNumber: 1,
      weekNumber: 1,
      prevWeekId: null,
      days: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, split: '', exercises: [] })),
    })

    await addExercise(weeks[0].id, 2, 'Squat', '3 × 5')
    await ensureFirstWeek(today)
    const saved = await db.weeks.get(weeks[0].id)
    expect(saved?.days[2].exercises.map((exercise) => exercise.name)).toEqual(['Squat'])
  })

  it('no rollover fires mid-week (Wed Jul 15)', async () => {
    await importData(seedData)
    expect(await ensureRolledOver(new Date(2026, 6, 15))).toBeNull()
    expect(await db.weeks.count()).toBe(2)
  })

  it('Sunday Jul 19 generates Meso 9 Week 3 with carried weights + lineage', async () => {
    await importData(seedData)
    const id = await ensureRolledOver(new Date(2026, 6, 19))
    expect(id).toBe('2026-07-20')
    const w3 = (await db.weeks.get('2026-07-20'))!
    expect(w3.mesoNumber).toBe(9)
    expect(w3.weekNumber).toBe(3)
    expect(w3.prevWeekId).toBe('2026-07-13')
    const bench = w3.days[0].exercises.find((e) => e.name === 'Barbell Bench Press')!
    expect(bench.prevWeightText).toBe('15+15') // week 2 logged weight
    expect(bench.setReps).toEqual([null, null, null, null])
    const w2bench = (await db.weeks.get('2026-07-13'))!.days[0].exercises.find(
      (e) => e.name === 'Barbell Bench Press',
    )!
    expect(bench.sourceId).toBe(w2bench.id)
  })

  it('concurrent rollover calls create exactly one week', async () => {
    await importData(seedData)
    const today = new Date(2026, 6, 19)
    await Promise.all([ensureRolledOver(today), ensureRolledOver(today), ensureRolledOver(today)])
    expect(await db.weeks.count()).toBe(3)
  })

  it('multi-week gap → single jump (no phantom weeks)', async () => {
    await importData(seedData)
    const id = await ensureRolledOver(new Date(2026, 7, 12)) // Wed Aug 12, 4 weeks later
    expect(id).toBe('2026-08-10')
    expect(await db.weeks.count()).toBe(3) // seed 2 + exactly one new
    const w = (await db.weeks.get('2026-08-10'))!
    expect(w.weekNumber).toBe(3) // tracked weeks, not calendar weeks
    expect(w.prevWeekId).toBe('2026-07-13')
  })

  it('walking Sundays crosses the meso boundary: W3 → W4 → Meso 10 W1', async () => {
    await importData(seedData)
    await ensureRolledOver(new Date(2026, 6, 19)) // → W3 (Jul 20)
    await ensureRolledOver(new Date(2026, 6, 26)) // → W4 (Jul 27)
    const id = await ensureRolledOver(new Date(2026, 7, 2)) // → Meso 10 W1 (Aug 3)
    expect(id).toBe('2026-08-03')
    const w = (await db.weeks.get('2026-08-03'))!
    expect(w.mesoNumber).toBe(10)
    expect(w.weekNumber).toBe(1)
  })

  it('plan edits carry forward through rollover', async () => {
    await importData(seedData)
    await addExercise('2026-07-13', 4, 'Kroc Row', '2 × 8–12')
    const w2 = (await db.weeks.get('2026-07-13'))!
    const warmup = w2.days[0].exercises.find((e) => e.name === 'shoulder warmup')!
    await removeExercise('2026-07-13', warmup.id)
    await ensureRolledOver(new Date(2026, 6, 19))
    const w3 = (await db.weeks.get('2026-07-20'))!
    expect(w3.days[4].exercises.some((e) => e.name === 'Kroc Row')).toBe(true)
    expect(w3.days[0].exercises.some((e) => e.name === 'shoulder warmup')).toBe(false)
  })
})

describe('mutations', () => {
  it('setRep grows the array, clamps, and persists', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const ex = w2.days[3].exercises.find((e) => e.name === 'Incline Machine Press')!
    await setRep('2026-07-13', ex.id, 5, 150)
    const after = (await db.weeks.get('2026-07-13'))!.days[3].exercises.find((e) => e.id === ex.id)!
    expect(after.setReps[5]).toBe(99) // clamped
    expect(after.setReps.length).toBe(6)
  })

  it('description edits reconcile setReps without deleting logged values', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const curl = w2.days[1].exercises.find((e) => e.name === 'hammer curl')! // 3 × 8–12, logged 12/12/12
    await setExerciseDescription('2026-07-13', curl.id, '5 sets × 8–12')
    let after = (await db.weeks.get('2026-07-13'))!.days[1].exercises.find((e) => e.id === curl.id)!
    expect(after.setReps).toEqual([12, 12, 12, null, null]) // grown
    await setExerciseDescription('2026-07-13', curl.id, '2 sets × 8–12')
    after = (await db.weeks.get('2026-07-13'))!.days[1].exercises.find((e) => e.id === curl.id)!
    expect(after.setReps).toEqual([12, 12, 12]) // trailing nulls trimmed, logged values kept
  })

  it('copyExercisesToDay appends clean clones in plan order, sources untouched', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const [first, second] = w2.days[0].exercises
    const before5 = w2.days[5].exercises.length
    // ids passed in reverse — plan order must win
    await copyExercisesToDay('2026-07-13', [second.id, first.id], 5)
    const after = (await db.weeks.get('2026-07-13'))!
    const clones = after.days[5].exercises.slice(before5)
    expect(clones.map((e) => e.name)).toEqual([first.name, second.name])
    for (const [i, src] of [first, second].entries()) {
      const clone = clones[i]
      expect(clone.id).not.toBe(src.id)
      expect(clone.sourceId).toBeNull()
      expect(clone.description).toBe(src.description)
      expect(clone.setReps).toEqual(new Array(src.setReps.length).fill(null))
      expect(clone.weightText).toBe('')
      expect(clone.prevWeightText).toBe(src.weightText || src.prevWeightText)
    }
    expect(after.days[0].exercises.map((e) => e.id)).toEqual(w2.days[0].exercises.map((e) => e.id))
  })

  it('moveExercisesToDay appends across days in plan order and keeps logged data', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const [d0a, d0b] = w2.days[0].exercises
    const d1a = w2.days[1].exercises[0]
    const before5 = w2.days[5].exercises.length
    // scrambled input order — result must follow day-then-position order
    await moveExercisesToDay('2026-07-13', [d1a.id, d0b.id, d0a.id], 5)
    const after = (await db.weeks.get('2026-07-13'))!
    const moved = after.days[5].exercises.slice(before5)
    expect(moved.map((e) => e.id)).toEqual([d0a.id, d0b.id, d1a.id])
    expect(moved[1].setReps).toEqual(d0b.setReps) // logged reps travel
    expect(moved[1].weightText).toBe(d0b.weightText)
    expect(after.days[0].exercises.map((e) => e.id)).toEqual(w2.days[0].exercises.slice(2).map((e) => e.id))
    expect(after.days[1].exercises.some((e) => e.id === d1a.id)).toBe(false)
  })

  it('moveExercisesToDay to the same day appends at the end', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const ids = w2.days[1].exercises.map((e) => e.id)
    await moveExercisesToDay('2026-07-13', [ids[0]], 1)
    const after = (await db.weeks.get('2026-07-13'))!
    expect(after.days[1].exercises.map((e) => e.id)).toEqual([...ids.slice(1), ids[0]])
  })

  it('reorder validates id sets and applies order', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    const ids = w2.days[1].exercises.map((e) => e.id)
    const reversed = [...ids].reverse()
    await setExerciseOrder('2026-07-13', 1, reversed)
    const after = (await db.weeks.get('2026-07-13'))!
    expect(after.days[1].exercises.map((e) => e.id)).toEqual(reversed)
    await setExerciseOrder('2026-07-13', 1, reversed.slice(1)) // wrong length → ignored
    expect((await db.weeks.get('2026-07-13'))!.days[1].exercises.map((e) => e.id)).toEqual(reversed)
  })
})

describe('export / import / reset', () => {
  it('round-trips through validateImport + importData', async () => {
    await importData(seedData)
    const w2 = (await db.weeks.get('2026-07-13'))!
    await setWeightText('2026-07-13', w2.days[0].exercises[0].id, 'test-weight', 'lb')
    const dump = await exportData()
    expect(dump.version).toBe(2)
    await resetWorkouts(new Date(2026, 6, 15))
    expect(await db.weeks.count()).toBe(1)
    const fresh = (await db.weeks.get('2026-07-13'))!
    expect(fresh.days.every((day) => day.exercises.length === 0)).toBe(true)
    const weeks = validateImport(JSON.parse(JSON.stringify(dump)))
    await importData(weeks)
    const restored = (await db.weeks.get('2026-07-13'))!
    expect(restored.days[0].exercises[0].weightText).toBe('test-weight')
    expect(restored.days[0].exercises[0].weightUnit).toBe('lb')
    expect('weightUnit' in restored.days[0].exercises[1]).toBe(false) // legacy record stays unitless (= kg)
    expect(await db.weeks.count()).toBe(2)
  })

  it('validateImport accepts version 1 backups and rejects unknown units', async () => {
    await importData(seedData)
    const dump = JSON.parse(JSON.stringify(await exportData()))
    expect(validateImport({ ...dump, version: 1 })).toHaveLength(dump.weeks.length)
    dump.weeks[0].days[0].exercises[0].weightUnit = 'stone'
    expect(() => validateImport(dump)).toThrow(/weightUnit/)
  })

  it('validateImport rejects malformed backups', async () => {
    await importData(seedData)
    const dump = JSON.parse(JSON.stringify(await exportData())) as Record<string, unknown>
    expect(() => validateImport({})).toThrow(/version/)
    expect(() => validateImport({ version: 1, weeks: [] })).toThrow(/no weeks/)
    const badDay = JSON.parse(JSON.stringify(dump))
    badDay.weeks[0].days[6].dayOfWeek = 0 // duplicate Monday, no Sunday
    expect(() => validateImport(badDay)).toThrow(/Mon–Sun/)
    const badRep = JSON.parse(JSON.stringify(dump))
    badRep.weeks[1].days[0].exercises[1].setReps[0] = 3.5
    expect(() => validateImport(badRep)).toThrow(/rep value/)
    const notMonday = JSON.parse(JSON.stringify(dump))
    notMonday.weeks[0].id = '2026-07-07'
    notMonday.weeks[0].startDate = '2026-07-07'
    expect(() => validateImport(notMonday)).toThrow(/Monday/)
  })

  it('validateImport rejects data that would corrupt the app after import', async () => {
    await importData(seedData)
    const dump = JSON.stringify(await exportData())
    const bad = (mutate: (d: any) => void) => {
      const d = JSON.parse(dump)
      mutate(d)
      return () => validateImport(d)
    }
    // all 7 days present but out of order: TodayScreen indexes by position
    expect(bad((d) => d.weeks[0].days.reverse())).toThrow(/in order/)
    expect(bad((d) => (d.weeks[0].days[0].dayOfWeek = '0'))).toThrow(/in order/)
    expect(bad((d) => (d.weeks[0].days[3] = null))).toThrow(/in order/)
    expect(bad((d) => (d.weeks[0].days[0].exercises[0] = null))).toThrow(/malformed exercise/)
    expect(bad((d) => delete d.weeks[0].updatedAt)).toThrow(/updatedAt/)
    expect(bad((d) => (d.weeks[0].createdAt = '1'))).toThrow(/createdAt/)
    expect(bad((d) => (d.weeks[0].updatedAt = Date.now() + 7 * 24 * 3600e3))).toThrow(/updatedAt/)
    expect(bad((d) => (d.exportedAtMs = 1e15))).toThrow(/exportedAtMs/)
    expect(bad((d) => (d.weeks[1].id = d.weeks[1].startDate = '2026-02-30'))).toThrow(/bad week id/)
    expect(bad((d) => (d.weeks[0].weekNumber = 50))).toThrow(/week number/)
    expect(bad((d) => (d.weeks[1].prevWeekId = '2099-01-05'))).toThrow(/prevWeekId/)
    expect(bad((d) => (d.weeks[0].days[1].exercises[0].id = d.weeks[0].days[0].exercises[0].id))).toThrow(
      /duplicate exercise id/,
    )
    expect(bad((d) => (d.weeks[0].days[0].exercises[0].name = 'x'.repeat(5000)))).toThrow(/exercise name/)
    expect(bad((d) => (d.weeks[0].days[0].exercises[0].setReps = new Array(500).fill(null)))).toThrow(/setReps/)
  })

  it('validateImport keeps only known fields', async () => {
    await importData(seedData)
    const d = JSON.parse(JSON.stringify(await exportData()))
    d.weeks[0].extra = 'x'
    d.weeks[0].days[0].exercises[0].html = '<img onerror=alert(1)>'
    const [w] = validateImport(JSON.parse(JSON.stringify(d).replace('"extra"', '"__proto__"')))
    expect(Object.keys(w).sort()).toEqual(
      ['createdAt', 'days', 'id', 'mesoNumber', 'prevWeekId', 'startDate', 'updatedAt', 'weekNumber'],
    )
    expect('html' in w.days[0].exercises[0]).toBe(false)
    expect(({} as Record<string, unknown>).extra).toBeUndefined()
  })
})
