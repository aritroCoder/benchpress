// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setRep } from '../../db/repo'
import { DAY_NAMES } from '../../domain/dates'
import type { BadgeInfo } from '../../domain/progression'
import type { Exercise, Week } from '../../domain/types'
import seed from '../../seed/seed.json'
import { haptics } from '../haptics'
import { ExerciseCard } from './ExerciseCard'

vi.mock('../../db/repo', () => ({
  addSetSlot: vi.fn(),
  removeSetSlot: vi.fn(),
  setRep: vi.fn(),
  setWeightText: vi.fn(),
}))

// Expected progression thresholds for the bundled plan, independent of parseTarget.
const targets: Record<string, [sets: number, reps: number] | null> = {
  '': null,
  '2–3 sets': null,
  'ab crunches': null,
  'yoga mat ab crunches': null,
  '4 sets × 5–8 reps': [4, 8],
  '3 sets × 6–10 reps': [3, 10],
  '3 sets × 8–12 reps': [3, 12],
  '3 sets × 10–15 reps': [3, 15],
  '3 sets x 6-8 reps': [3, 8],
  '2 set × 8–12 reps': [2, 12],
  '3 sets × 8–12': [3, 12],
  '3 sets × 12–15': [3, 15],
  '3 sets × 10–15': [3, 15],
  '3 sets × 15–20': [3, 20],
  '3 × 8–12': [3, 12],
  '3 × 6–10': [3, 10],
  '3 × 10–15': [3, 15],
  '2 × 12–20 lateral + same reps front': [2, 20],
  '4 × 6–10': [4, 10],
  '1 set + 1 set + 1 set x 10–15 reps': [3, 15],
  '3 × 12–20': [3, 20],
  '2 × 8–12': [2, 12],
  '2 sets x 10-15': [2, 15],
  '4 × 5–8': [4, 8],
  '4 × 10–15': [4, 15],
  '3 × 12–20 lateral + same reps front': [3, 20],
  '3 sets x 6-8 reps (neutral, supinated, jumping pronated)': [3, 8],
}

const exercises = (seed as Week[]).flatMap((week) =>
  week.days.flatMap((day) =>
    day.exercises.map((exercise) => ({
      label: `Week ${week.weekNumber}, ${DAY_NAMES[day.dayOfWeek]}: ${exercise.name}`,
      weekId: week.id,
      exercise,
    })),
  ),
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function render(weekId: string, exercise: Exercise, badge?: BadgeInfo) {
  act(() => root.render(<ExerciseCard weekId={weekId} ex={exercise} badge={badge} editable />))
}

function click(selector: string) {
  const button = container.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).not.toBeNull()
  act(() => button!.click())
}

function expectStatus(text: string) {
  const pills = container.querySelectorAll('.card-head .pill')
  expect(pills).toHaveLength(1)
  expect(pills[0].textContent?.trim()).toBe(text)
}

it.each(exercises)('$label shows the correct progression status', ({ weekId, exercise }) => {
  expect(Object.hasOwn(targets, exercise.description), exercise.description).toBe(true)
  const target = targets[exercise.description]

  if (!target) {
    const lastReps = exercise.setReps.map(() => 12)
    const completed = { ...exercise, setReps: lastReps }
    const badge = { matched: true, progress: false, lastWeightText: '5', lastReps }
    render(weekId, completed, badge)
    expectStatus('Done')
    click('.card-fold-btn')
    expectStatus('Done')
    expect(container.textContent).toContain('Add a rep target in Plan to track progression.')
    return
  }

  const [sets, reps] = target
  const qualifyingReps = Array.from({ length: sets }, () => reps)
  const earlierSets = qualifyingReps.slice(0, -1)
  const shortReps = [...earlierSets, reps - 1]
  render(weekId, { ...exercise, setReps: shortReps }, {
    matched: true,
    progress: false,
    lastWeightText: '',
    lastReps: shortReps,
  })
  expect(container.querySelector('.card-fold-btn')).not.toBeNull()
  expectStatus('Done')
  expect(container.textContent).toContain(`Progression requires ${sets} × ${reps} reps.`)

  render(weekId, { ...exercise, setReps: qualifyingReps })
  expect(container.querySelector('.card-fold-btn')).not.toBeNull()
  expectStatus('Progression earned')

  click('.card-fold-btn')
  expect(container.querySelector('.card-head-btn')).not.toBeNull()
  expectStatus('Progression earned')

  render(weekId, { ...exercise, setReps: shortReps })
  expectStatus('Done')
  expect(container.textContent).toContain(`Progression requires ${sets} × ${reps} reps.`)

  render(weekId, { ...exercise, setReps: [...earlierSets, null] })
  expectStatus(`${sets - 1}/${sets}`)
})

it('awards shoulder warmup progression only after the saved rep range is met', () => {
  const weekId = '2026-12-07'
  const lastReps = [12, 12, 12]
  const warmup: Exercise = {
    id: 'warmup',
    sourceId: 'previous-warmup',
    name: 'shoulder warmup',
    description: '',
    weightText: '5',
    prevWeightText: '5',
    setReps: lastReps,
  }
  const badge = { matched: true, progress: false, lastWeightText: '5', lastReps }

  render(weekId, warmup, badge)
  expectStatus('Done')

  render(weekId, { ...warmup, description: '3 × 8–15' }, badge)
  expectStatus('Done')

  render(weekId, { ...warmup, description: '3 × 8–12' }, badge)
  expectStatus('Progression earned')
})

it('logs the suggested reps in one tap and lets the saved count be edited', () => {
  const weekId = '2026-07-13'
  const exercise: Exercise = {
    id: 'bench',
    sourceId: null,
    name: 'Barbell Bench Press',
    description: '1 × 5–8',
    weightText: '',
    prevWeightText: '',
    setReps: [null],
  }

  act(() => root.render(<ExerciseCard weekId={weekId} ex={exercise} editable current />))
  expect(container.querySelector('.set-log-hint')?.textContent).toBe('suggested')
  click('button.set-log')
  expect(setRep).toHaveBeenCalledExactlyOnceWith(weekId, exercise.id, 0, 8)
  expect(container.querySelector('input.set-input')).toBeNull()

  act(() => root.render(<ExerciseCard weekId={weekId} ex={{ ...exercise, setReps: [8] }} editable current />))
  click('button.set-value')
  const editor = container.querySelector<HTMLInputElement>('input.set-input')!
  expect(editor.value).toBe('8')
  editor.value = '7'
  click('button[aria-label="confirm set 1 reps"]')
  expect(setRep).toHaveBeenLastCalledWith(weekId, exercise.id, 0, 7)
})

it('updates the badge when reps change and delays only the haptic', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const vibrate = vi.spyOn(haptics, 'progress')
  const weekId = '2026-07-13'
  const exercise: Exercise = {
    id: 'bench',
    sourceId: null,
    name: 'Barbell Bench Press',
    description: '4 sets × 5–8 reps',
    weightText: '',
    prevWeightText: '',
    setReps: [8, 8, 8, null],
  }

  render(weekId, exercise)
  expectStatus('3/4')
  click('button[aria-label="set 4: log 8 reps"]')
  expect(setRep).toHaveBeenLastCalledWith(weekId, exercise.id, 3, 8)
  render(weekId, { ...exercise, setReps: [8, 8, 8, 8] })
  expectStatus('Progression earned')
  expect(vibrate).not.toHaveBeenCalled()

  click('button[aria-label="set 4: one rep less"]')
  expect(setRep).toHaveBeenLastCalledWith(weekId, exercise.id, 3, 7)
  render(weekId, { ...exercise, setReps: [8, 8, 8, 7] })
  expectStatus('Done')
  act(() => vi.advanceTimersByTime(1200))
  expect(vibrate).not.toHaveBeenCalled()

  click('button[aria-label="set 4: one rep more"]')
  expect(setRep).toHaveBeenLastCalledWith(weekId, exercise.id, 3, 8)
  render(weekId, { ...exercise, setReps: [8, 8, 8, 8] })
  expectStatus('Progression earned')
  act(() => vi.advanceTimersByTime(1200))
  expect(vibrate).toHaveBeenCalledOnce()
  expectStatus('Progression earned')

  click('button[aria-label="set 4 logged, tap to unlog"]')
  expect(setRep).toHaveBeenLastCalledWith(weekId, exercise.id, 3, null)
  render(weekId, exercise)
  expectStatus('3/4')
})
