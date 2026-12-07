import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, Reorder, motion, useDragControls } from 'motion/react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import type { Day, Exercise, Week } from '../domain/types'
import { DAY_ABBR, DAY_NAMES, weekDateRange, weekLabel } from '../domain/dates'
import { parseTarget } from '../domain/target'
import {
  addExercise,
  copyExercisesToDay,
  moveExercisesToDay,
  removeExercise,
  setExerciseDescription,
  setExerciseName,
  setExerciseOrder,
  setSplit,
} from '../db/repo'
import { useTextField } from './useTextField'
import { haptics } from './haptics'
import { collapseBlock, moveBlock } from './groupReorder'

function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  )
}
const GRIP = 'M6 4.5h.01M12 4.5h.01M6 9h.01M12 9h.01M6 13.5h.01M12 13.5h.01'
const CROSS = 'M5 5l8 8M13 5l-8 8'
const BACK = 'M11 4 6 9l5 5'
const TICK = 'M4.5 9.5 7.5 12.5 13.5 5.5'

function hasLoggedData(ex: Exercise): boolean {
  return ex.weightText.trim() !== '' || ex.setReps.some((r) => r != null)
}

function ExerciseEditorRow({
  weekId,
  ex,
  selectMode,
  isSelected,
  onToggle,
  groupDrag,
  onGroupDrop,
  onMove,
  onGroupMove,
  isFirst,
  isLast,
}: {
  weekId: string
  ex: Exercise
  selectMode: boolean
  isSelected: boolean
  onToggle: () => void
  groupDrag: boolean
  onGroupDrop: (draggedId: string) => void
  onMove: (delta: -1 | 1) => void
  onGroupMove: (delta: -1 | 1) => void
  isFirst: boolean
  isLast: boolean
}) {
  const controls = useDragControls()
  // tapping the grip (without dragging) offers Move up / Move down — reordering without a drag gesture
  const [moveMenu, setMoveMenu] = useState(false)
  const dragged = useRef(false)
  const gripRef = useRef<HTMLButtonElement>(null)
  const toggleMenu = () => {
    if (!dragged.current) setMoveMenu(!moveMenu)
    dragged.current = false
  }
  const closeMenu = () => {
    setMoveMenu(false)
    requestAnimationFrame(() => gripRef.current?.focus())
  }
  const groupMenu = selectMode && groupDrag && isSelected
  const canReorder = !selectMode || groupMenu
  const name = useTextField(ex.name, (v) => void setExerciseName(weekId, ex.id, v))
  const desc = useTextField(ex.description, (v) => void setExerciseDescription(weekId, ex.id, v))
  const target = parseTarget(desc.text)

  const del = () => {
    const why = hasLoggedData(ex) ? ' It has logged sets/weights this week.' : ''
    if ((why || ex.description.trim()) && !window.confirm(`Delete "${ex.name}"?${why}`)) return
    void removeExercise(weekId, ex.id)
  }

  const grip = (
    <button
      ref={gripRef}
      type="button"
      className="drag-handle"
      aria-label={groupMenu ? 'reorder selected exercises' : `reorder ${ex.name}`}
      aria-expanded={moveMenu}
      onPointerDown={(e) => {
        e.preventDefault()
        dragged.current = false
        controls.start(e)
      }}
      onClick={toggleMenu}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          const delta = e.key === 'ArrowUp' ? -1 : 1
          if (groupMenu) onGroupMove(delta)
          else onMove(delta)
        }
      }}
    >
      <Icon d={GRIP} />
    </button>
  )

  return (
    <Reorder.Item
      value={ex.id}
      dragListener={false}
      dragControls={controls}
      className={`editor-row${selectMode ? ' selectable' : ''}${selectMode && isSelected ? ' selected' : ''}${moveMenu && canReorder ? ' moving' : ''}`}
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      onDragStart={() => (dragged.current = true)}
      onDragEnd={selectMode && groupDrag ? () => onGroupDrop(ex.id) : undefined}
    >
      {!selectMode && grip}
      {selectMode ? (
        <button type="button" className="select-toggle" role="checkbox" aria-checked={isSelected} onClick={onToggle}>
          <span className={isSelected ? 'check-dot on' : 'check-dot'} aria-hidden>
            {isSelected && <Icon d={TICK} size={14} />}
          </span>
          <span className="editor-fields select-fields">
            <span className="select-name">{ex.name}</span>
            {ex.description && <span className="select-desc">{ex.description}</span>}
          </span>
        </button>
      ) : (
        <div className="editor-fields">
          <input
            className="editor-name"
            value={name.text}
            onChange={(e) => name.onChange(e.target.value)}
            onBlur={name.flush}
            placeholder="Exercise name"
            aria-label="Exercise name"
          />
          <input
            className="editor-desc"
            value={desc.text}
            onChange={(e) => desc.onChange(e.target.value)}
            onBlur={desc.flush}
            placeholder="Add target, e.g. 3 × 8–12"
            aria-label={`${ex.name} target`}
            aria-describedby={desc.text.trim() !== '' && !target ? `${ex.id}-target-hint` : undefined}
            autoCapitalize="off"
          />
          {desc.text.trim() !== '' && !target && (
            <span className="target-hint" id={`${ex.id}-target-hint`}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
                <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 7.2v4M8 4.8v.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              <span>For progression, try <span className="target-example">3 × 8–12</span></span>
            </span>
          )}
        </div>
      )}
      {groupMenu && grip}
      {!selectMode && (
        <motion.button type="button" className="del-btn" whileTap={{ scale: 0.88 }} onClick={del} aria-label={`delete ${ex.name}`}>
          <Icon d={CROSS} size={16} />
        </motion.button>
      )}
      {moveMenu && canReorder && (
        <div className="move-menu" role="group" aria-label={groupMenu ? 'move selected exercises' : `move ${ex.name}`}>
          <button
            type="button"
            className="move-btn"
            disabled={!groupMenu && isFirst}
            onClick={() => (groupMenu ? onGroupMove(-1) : onMove(-1))}
          >
            ↑ {groupMenu ? 'Selection up' : 'Move up'}
          </button>
          <button
            type="button"
            className="move-btn"
            disabled={!groupMenu && isLast}
            onClick={() => (groupMenu ? onGroupMove(1) : onMove(1))}
          >
            ↓ {groupMenu ? 'Selection down' : 'Move down'}
          </button>
          <button type="button" className="move-btn done" onClick={closeMenu}>
            Done
          </button>
        </div>
      )}
    </Reorder.Item>
  )
}

function DayEditor({
  week,
  day,
  selectMode,
  selected,
  onToggle,
  groupDrag,
}: {
  week: Week
  day: Day
  selectMode: boolean
  selected: ReadonlySet<string>
  onToggle: (id: string) => void
  groupDrag: boolean
}) {
  const split = useTextField(day.split, (v) => void setSplit(week.id, day.dayOfWeek, v))
  const [order, setOrder] = useState(() => day.exercises.map((e) => e.id))
  const orderRef = useRef(order)

  useEffect(() => {
    setOrder(day.exercises.map((e) => e.id))
  }, [day.exercises])

  useEffect(() => {
    orderRef.current = order
  }, [order])

  const byId = new Map(day.exercises.map((e) => [e.id, e]))

  // group drag persists once, on drop — the whole selection lands as one block
  const move = (id: string, delta: -1 | 1) => {
    const next = [...orderRef.current]
    const i = next.indexOf(id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    setOrder(next)
    void setExerciseOrder(week.id, day.dayOfWeek, next)
  }

  // the selection moves as one block past its unselected neighbour
  const groupMove = (delta: -1 | 1) => {
    const next = moveBlock(orderRef.current, selected, delta)
    setOrder(next)
    void setExerciseOrder(week.id, day.dayOfWeek, next)
  }

  const onGroupDrop = (draggedId: string) => {
    const next = collapseBlock(
      orderRef.current,
      draggedId,
      selected,
      day.exercises.map((e) => e.id),
    )
    setOrder(next)
    void setExerciseOrder(week.id, day.dayOfWeek, next)
  }

  return (
    <section className="day-editor">
      <div className="day-editor-head">
        <h3>{DAY_NAMES[day.dayOfWeek]}</h3>
        {selectMode ? (
          day.split && <span className="split-tag split-static">{day.split}</span>
        ) : (
          <input
            className="split-input"
            value={split.text}
            onChange={(e) => split.onChange(e.target.value)}
            onBlur={split.flush}
            placeholder="Split"
            aria-label={`${DAY_NAMES[day.dayOfWeek]} split`}
          />
        )}
      </div>
      <Reorder.Group
        axis="y"
        values={order}
        onReorder={(ids: string[]) => {
          setOrder(ids)
          if (!selectMode) void setExerciseOrder(week.id, day.dayOfWeek, ids)
        }}
        as="div"
      >
        <AnimatePresence initial={false}>
          {order.map((id, idx) => {
            const ex = byId.get(id)
            return ex ? (
              <ExerciseEditorRow
                key={id}
                weekId={week.id}
                ex={ex}
                selectMode={selectMode}
                isSelected={selected.has(id)}
                onToggle={() => onToggle(id)}
                groupDrag={groupDrag}
                onGroupDrop={onGroupDrop}
                onMove={(d) => move(id, d)}
                onGroupMove={groupMove}
                isFirst={idx === 0}
                isLast={idx === order.length - 1}
              />
            ) : null
          })}
        </AnimatePresence>
      </Reorder.Group>
      {!selectMode && (
        <motion.button
          type="button"
          className="add-ex-btn"
          whileTap={{ scale: 0.95 }}
          onClick={() => void addExercise(week.id, day.dayOfWeek, 'New exercise', '')}
        >
          + Add exercise
        </motion.button>
      )}
    </section>
  )
}

function PlanEditor({
  week,
  weeks,
  isPast,
  onPickWeek,
}: {
  week: Week
  weeks: Week[]
  isPast: boolean
  onPickWeek: (id: string) => void
}) {
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [pending, setPending] = useState<'copy' | 'move' | null>(null)
  const [toast, setToast] = useState('')
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2600)
    return () => clearTimeout(t)
  }, [toast])

  const exitSelect = () => {
    setSelectMode(false)
    setSelected(new Set())
    setPending(null)
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const selectBtn = useRef<HTMLButtonElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const focusIn = (sel: string) => requestAnimationFrame(() => barRef.current?.querySelector<HTMLElement>(sel)?.focus())

  const apply = async (dayOfWeek: number) => {
    if (selected.size === 0 || !pending) return
    const op = pending === 'copy' ? copyExercisesToDay : moveExercisesToDay
    const n = selected.size
    const split = week.days[dayOfWeek].split
    try {
      await op(week.id, [...selected], dayOfWeek)
    } catch {
      setToast(`Couldn't ${pending} the selected exercises. Try again.`)
      return
    }
    haptics.commit()
    setToast(
      `${pending === 'copy' ? 'Copied' : 'Moved'} ${n} exercise${n === 1 ? '' : 's'} to ${DAY_NAMES[dayOfWeek]}${split ? ` · ${split}` : ''}`,
    )
    exitSelect()
    requestAnimationFrame(() => selectBtn.current?.focus())
  }

  // group drag is offered only when every selected exercise lives on one day
  let dragDay: number | null = null
  for (const d of week.days) {
    if (!d.exercises.some((e) => selected.has(e.id))) continue
    if (dragDay != null) {
      dragDay = null
      break
    }
    dragDay = d.dayOfWeek
  }

  return (
    <>
      <header className="plan-head">
        <div className="plan-title">
          <h1>Plan</h1>
          <button
            ref={selectBtn}
            type="button"
            className={selectMode ? 'toggle on' : 'toggle'}
            onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
          >
            {selectMode ? 'Done' : 'Select'}
          </button>
        </div>
        <select
          className="week-select"
          value={week.id}
          onChange={(e) => onPickWeek(e.target.value)}
          aria-label="Week to edit"
        >
          {[...weeks].reverse().map((w) => (
            <option key={w.id} value={w.id}>
              {weekLabel(w)} · {weekDateRange(w)}
            </option>
          ))}
        </select>
      </header>
      {isPast && (
        <div className="banner banner-muted">
          <span>Edits apply only to this past week. Only the latest week is copied on Sunday.</span>
        </div>
      )}
      {week.days.map((day) => (
        <DayEditor
          key={`${week.id}:${day.dayOfWeek}`}
          week={week}
          day={day}
          selectMode={selectMode}
          selected={selected}
          onToggle={toggle}
          groupDrag={selectMode && dragDay === day.dayOfWeek}
        />
      ))}
      <div className="toast-region" role="status" aria-live="polite">
        <AnimatePresence>
          {toast && (
            <motion.p
              key={toast}
              className="toast"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              {toast}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {selectMode && (
          <motion.div
            ref={barRef}
            className={pending ? 'select-bar picking' : 'select-bar'}
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 20, opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
          >
            {pending == null ? (
              <>
                <span className="select-count">{selected.size} selected</span>
                <button
                  type="button"
                  className="select-action secondary"
                  disabled={selected.size === 0}
                  onClick={() => {
                    setPending('copy')
                    focusIn('.select-day:not(:disabled)')
                  }}
                >
                  Copy to…
                </button>
                <button
                  type="button"
                  className="select-action"
                  disabled={selected.size === 0}
                  onClick={() => {
                    setPending('move')
                    focusIn('.select-day:not(:disabled)')
                  }}
                >
                  Move to…
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="select-back"
                  onClick={() => {
                    focusIn(pending === 'copy' ? '.select-action.secondary' : '.select-action:not(.secondary)')
                    setPending(null)
                  }}
                  aria-label="back"
                >
                  <Icon d={BACK} size={20} />
                </button>
                <span className="select-verb">
                  {pending === 'copy' ? 'Copy' : 'Move'} {selected.size} to…
                </span>
                <div className="select-days">
                  {DAY_ABBR.map((abbr, i) => (
                    <button
                      key={abbr}
                      type="button"
                      className="select-day"
                      disabled={pending === 'move' && dragDay === i}
                      onClick={() => void apply(i)}
                      aria-label={`${DAY_NAMES[i]}${week.days[i].split ? `, ${week.days[i].split}` : ''}${pending === 'move' && dragDay === i ? ', source day' : ''}`}
                    >
                      <span className="select-day-abbr">{abbr}</span>
                      <span className="select-day-split">{week.days[i].split}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export function WeekEditorScreen() {
  const weeks = useLiveQuery(() => db.weeks.orderBy('id').toArray(), [])
  const [selectedId, setSelectedId] = useState<string | null>(null)

  if (!weeks || weeks.length === 0) return null

  const latest = weeks[weeks.length - 1]
  const week = weeks.find((w) => w.id === selectedId) ?? latest
  const isPast = week.id !== latest.id

  return (
    <div className="screen">
      <PlanEditor key={week.id} week={week} weeks={weeks} isPast={isPast} onPickWeek={setSelectedId} />
    </div>
  )
}
