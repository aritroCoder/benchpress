import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { Exercise } from '../../domain/types'
import type { BadgeInfo } from '../../domain/progression'
import { metProgression } from '../../domain/progression'
import { parseTarget } from '../../domain/target'
import { addSetSlot, removeSetSlot, setRep, setWeightText } from '../../db/repo'
import { haptics } from '../haptics'
import { useTextField } from '../useTextField'

const fade = { duration: 0.16, ease: 'easeOut' } as const

function ArrowUp({ size = 11 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 10.5V1.5M2 5.5 6 1.5l4 4" />
    </svg>
  )
}

function Check({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M2.5 6.5 5 9l4.5-6" />
    </svg>
  )
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={open ? 'chevron open' : 'chevron'} viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function Num({ value }: { value: number | null }) {
  return (
    <motion.span
      key={String(value)}
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.12, ease: 'easeOut' }}
      className="set-num"
    >
      {value ?? '–'}
    </motion.span>
  )
}

interface Props {
  weekId: string
  ex: Exercise
  badge?: BadgeInfo
  editable: boolean
  /** Today only: copy last week's weight into a blank field. History edits must never write it. */
  autofillWeight?: boolean
  /** this card holds the next set to do — its first empty set gets the "up next" treatment */
  current?: boolean
  /** Today: tells the day which exercise the lifter is on, so the up-next cue follows them */
  onInteract?: () => void
  /** finished cards open folded (Today); History edit shows everything open */
  startFolded?: boolean
}

export function ExerciseCard({ weekId, ex, badge, editable, autofillWeight = false, current = false, onInteract, startFolded = true }: Props) {
  const target = parseTarget(ex.description)
  const met = metProgression(ex.description, ex.setReps)
  const loggedCount = ex.setReps.filter((r) => r != null).length
  const allLogged = loggedCount === ex.setReps.length
  const nextIdx = current ? ex.setReps.findIndex((r) => r == null) : -1

  const cap = target?.sets ?? 8
  const canAdd = editable && ex.setReps.length < cap
  // removing only undoes added sets: below the prescription (3 when unprescribed) an empty set just stays unlogged
  const canRemove = editable && ex.setReps.length > (target?.sets ?? 3) && ex.setReps[ex.setReps.length - 1] == null

  // Cards already finished when the screen opens start folded to one summary line;
  // a card finished during the session stays open so the last set can still be fixed.
  const [folded, setFolded] = useState(startFolded && allLogged)
  const isFolded = folded && allLogged

  const [celebrate, setCelebrate] = useState(met)
  const interacted = useRef(false)
  const prevMet = useRef(met)

  // Celebrate only after `met` has HELD for a moment: tap-to-fill logs the top of
  // the range optimistically, so the user may be about to adjust down to their real
  // reps. Firing instantly would celebrate sets they didn't do.
  useEffect(() => {
    const was = prevMet.current
    prevMet.current = met
    if (met && !was && interacted.current) {
      const confirm = setTimeout(() => {
        haptics.progress()
        setCelebrate(true)
      }, 1200)
      return () => clearTimeout(confirm) // met dropped back below top → cancel
    }
    setCelebrate(met)
  }, [met])

  // Tapping a logged count opens it for typing; emptying the field clears the set.
  const [editing, setEditing] = useState<number | null>(null)
  const typed = useRef(false)
  useEffect(() => {
    typed.current = false
  }, [editing])
  // Unlogging remembers the count, so re-logging the same set offers it back.
  const cleared = useRef(new Map<number, number>())
  // The control that had focus can unmount on log/commit; keep keyboard users in the same row.
  const rowsRef = useRef<HTMLDivElement>(null)
  const refocus = (i: number, sel: string) =>
    requestAnimationFrame(() => rowsRef.current?.children[i]?.querySelector<HTMLElement>(sel)?.focus())

  const weight = useTextField(ex.weightText, (v) => void setWeightText(weekId, ex.id, v))

  // Weight defaults to last week's weight as a real (editable, committed) value.
  const autofilled = useRef(false)
  useEffect(() => {
    if (!autofilled.current && editable && autofillWeight && ex.weightText === '' && badge?.lastWeightText) {
      autofilled.current = true
      weight.onChange(badge.lastWeightText)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, autofillWeight, ex.weightText, badge?.lastWeightText])

  const fillFor = (i: number) => cleared.current.get(i) ?? target?.repHigh ?? badge?.lastReps?.[i] ?? 10

  const fill = (i: number) => {
    interacted.current = true
    onInteract?.()
    haptics.commit()
    const n = fillFor(i)
    cleared.current.delete(i)
    void setRep(weekId, ex.id, i, n)
  }

  const unlog = (i: number) => {
    const v = ex.setReps[i]
    if (v != null) cleared.current.set(i, v)
    haptics.tick()
    void setRep(weekId, ex.id, i, null)
  }

  const adjust = (i: number, delta: number) => {
    const v = ex.setReps[i]
    if (v == null) return
    const nv = Math.max(0, Math.min(99, v + delta))
    if (nv !== v) {
      interacted.current = true
      onInteract?.()
      haptics.tick()
      void setRep(weekId, ex.id, i, nv)
    }
  }

  // empty text: clears a logged set; on an unlogged set it just cancels
  const commitTyped = (i: number, text: string) => {
    setEditing(null)
    const t = text.trim()
    if (t === '') return ex.setReps[i] != null ? unlog(i) : undefined
    const n = Math.max(0, Math.min(99, Math.round(Number(t))))
    if (Number.isNaN(n) || n === ex.setReps[i]) return
    cleared.current.delete(i)
    interacted.current = true
    onInteract?.()
    haptics.tick()
    void setRep(weekId, ex.id, i, n)
  }

  const leaveEditor = (i: number, original: number | null, text: string) => {
    if (original != null || typed.current) commitTyped(i, text)
    else setEditing(null)
  }

  const typeInput = (i: number, v: number | null) => (
    <input
      className="set-log set-input"
      type="text"
      inputMode="numeric"
      enterKeyHint="done"
      pattern="[0-9]*"
      defaultValue={v ?? fillFor(i)}
      autoFocus
      onFocus={(e) => e.target.select()}
      // an empty set opened and left untouched isn't logged; Enter accepts the suggestion
      onChange={() => (typed.current = true)}
      onBlur={(e) => {
        // moving to this row's confirm button keeps the draft open; the button commits it
        const to = e.relatedTarget as HTMLElement | null
        if (to?.classList.contains('set-check') && to.closest('.set-row') === e.currentTarget.closest('.set-row')) return
        leaveEditor(i, v, e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          typed.current = true
          e.currentTarget.blur()
          refocus(i, '.set-value, .set-check')
        }
      }}
      aria-label={v == null ? `Set ${i + 1} reps, suggested ${fillFor(i)}` : `Set ${i + 1} reps. Leave empty to clear.`}
    />
  )

  const lastWeight = badge?.lastWeightText ?? ''
  // the cue holds until a non-empty, different weight is saved
  const addWeightDue =
    !!badge?.progress && (!editable || ex.weightText.trim() === '' || ex.weightText === lastWeight)

  const status = celebrate ? (
    <motion.span
      key="earned"
      className="pill pill-earned"
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
    >
      <ArrowUp size={10} /> Progression earned
    </motion.span>
  ) : allLogged ? (
    <motion.span key="done" className="pill pill-done" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={fade}>
      <Check size={11} /> Done
    </motion.span>
  ) : (
    <motion.span key="count" className="pill pill-count" initial={false} animate={{ opacity: 1 }}>
      {loggedCount}/{ex.setReps.length}
    </motion.span>
  )

  return (
    <div
      className={`card${current && !allLogged ? ' current' : ''}${celebrate && !isFolded ? ' card-met' : ''}${allLogged ? ' card-done' : ''}${isFolded ? ' folded' : ''}`}
      aria-label={`${ex.name}: ${loggedCount} of ${ex.setReps.length} sets logged${celebrate ? ', progression earned' : ''}`}
      role="group"
    >
      {isFolded ? (
        <button type="button" className="card-fold-btn" aria-expanded={false} onClick={() => setFolded(false)}>
          <span className="card-head">
            <h3>{ex.name}</h3>
            {celebrate ? (
              <span className="pill pill-earned soft">
                <ArrowUp size={10} /> Progression earned
              </span>
            ) : (
              <span className="pill pill-done">
                <Check size={11} /> Done
              </span>
            )}
            <Chevron open={false} />
          </span>
          <span className="card-summary">
            <span className="card-summary-reps">{ex.setReps.join(' · ')} reps</span>
            {ex.weightText.trim() !== '' && ex.weightText.trim() !== '0' && <span>· Weight {ex.weightText}</span>}
          </span>
        </button>
      ) : allLogged ? (
        <button type="button" className="card-head card-head-btn" aria-expanded onClick={() => setFolded(true)}>
          <h3>{ex.name}</h3>
          <AnimatePresence mode="wait" initial={false}>
            {status}
          </AnimatePresence>
          <Chevron open />
        </button>
      ) : (
        <div className="card-head">
          <h3>{ex.name}</h3>
          <AnimatePresence mode="wait" initial={false}>
            {status}
          </AnimatePresence>
        </div>
      )}
      <span className="sr-only" role="status">
        {celebrate ? `${ex.name}: progression earned` : ''}
      </span>

      {!isFolded && (
        <>
          {ex.description && <p className="card-desc">{ex.description}</p>}

          {editable ? (
            <label className="wt-field">
              <span className="wt-label">Weight</span>
              <input
                className={addWeightDue ? 'wt-input due' : 'wt-input'}
                aria-describedby={addWeightDue ? `${ex.id}-wt-hint` : undefined}
                placeholder="Enter weight"
                value={weight.text}
                onChange={(e) => weight.onChange(e.target.value)}
                onBlur={weight.flush}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
          ) : (
            ex.weightText && (
              <p className="wt-static">
                <span className="wt-label">Weight</span> {ex.weightText}
              </p>
            )
          )}
          {addWeightDue && (
            <motion.p id={`${ex.id}-wt-hint`} className="add-weight-hint" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={fade}>
              <ArrowUp /> <span>{lastWeight ? `Increase from ${lastWeight} (range maxed)` : 'Add weight (range maxed)'}</span>
            </motion.p>
          )}
          {!addWeightDue && lastWeight && editable && weight.text !== lastWeight && (
            <p className="last-weight">
              {badge?.lastReps?.some((r) => r != null) ? 'Last logged weight' : 'Carried-over weight'} {lastWeight}
            </p>
          )}

          {editable && (
            <div className="set-head" aria-hidden>
              <span className="set-no">Set</span>
              <span className="set-last">{badge?.lastReps?.some((r) => r != null) ? 'Last' : ''}</span>
              <span className="set-head-reps">Reps</span>
              <span className="set-head-check">Log</span>
            </div>
          )}
          <div className="set-rows" ref={rowsRef}>
            {ex.setReps.map((v, i) => {
              const lastRep = badge?.lastReps?.[i]
              const logged = v != null
              return (
                <div
                  key={i}
                  className={`set-row${logged ? ' logged' : ''}${i === nextIdx ? ' next' : ''}`}
                  onKeyDown={(e) => {
                    if (editing === i && e.key === 'Escape') {
                      setEditing(null)
                      refocus(i, logged ? '.set-value' : '.set-log')
                    }
                  }}
                >
                  <span className="set-no" aria-hidden>
                    {i + 1}
                  </span>
                  <span className="set-last">
                    {lastRep != null && <span className="sr-only">last time </span>}
                    {lastRep ?? ''}
                  </span>
                  {editable ? (
                    <>
                      {editing === i ? (
                        typeInput(i, v)
                      ) : logged ? (
                        <div className="set-ctrl">
                          <motion.button
                            type="button"
                            className="step-btn"
                            whileTap={{ scale: 0.92 }}
                            disabled={v <= 0}
                            onClick={() => adjust(i, -1)}
                            aria-label={`set ${i + 1}: one rep less`}
                          >
                            −
                          </motion.button>
                          <button
                            type="button"
                            className="set-value"
                            onClick={() => setEditing(i)}
                            aria-label={`set ${i + 1}: ${v} reps, tap to type`}
                          >
                            <Num value={v} />
                          </button>
                          <motion.button
                            type="button"
                            className="step-btn"
                            whileTap={{ scale: 0.92 }}
                            disabled={v >= 99}
                            onClick={() => adjust(i, 1)}
                            aria-label={`set ${i + 1}: one rep more`}
                          >
                            +
                          </motion.button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="set-log"
                          onClick={() => setEditing(i)}
                          aria-label={`set ${i + 1}: type reps, suggested ${fillFor(i)}`}
                        >
                          <span className="set-log-num">{fillFor(i)}</span>
                          {i === nextIdx && <span className="set-log-hint">suggested</span>}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`set-check${logged ? ' on' : ''}`}
                        // while the row is being typed in, the circle confirms the typed value (no blur race)
                        onPointerDown={(e) => editing === i && e.preventDefault()}
                        onBlur={(e) => {
                          // Leaving the confirm button follows the same save rule as leaving the input.
                          const input = editing === i ? rowsRef.current?.children[i]?.querySelector('input') : null
                          if (input && e.relatedTarget !== input) leaveEditor(i, v, input.value)
                        }}
                        onClick={() => {
                          const input = editing === i ? rowsRef.current?.children[i]?.querySelector('input') : null
                          if (input) commitTyped(i, input.value)
                          else if (logged) unlog(i)
                          else fill(i)
                        }}
                        aria-pressed={editing === i ? undefined : logged}
                        aria-label={
                          editing === i
                            ? `confirm set ${i + 1} reps`
                            : logged
                              ? `set ${i + 1} logged, tap to unlog`
                              : `set ${i + 1}: log ${fillFor(i)} reps`
                        }
                      >
                        <span className="set-check-dot">
                          <Check size={13} />
                        </span>
                      </button>
                    </>
                  ) : (
                    <span className="set-static">{v == null ? 'Not logged' : `${v} reps`}</span>
                  )}
                </div>
              )
            })}
          </div>

          {(canAdd || canRemove) && (
            <div className="set-actions">
              {canAdd && (
                <button type="button" className="text-btn" onClick={() => void addSetSlot(weekId, ex.id)}>
                  + Add set
                </button>
              )}
              {canRemove && (
                <button
                  type="button"
                  className="text-btn remove-set"
                  onClick={() => {
                    haptics.tick()
                    void removeSetSlot(weekId, ex.id)
                  }}
                >
                  − Remove set
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
