import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import type { Week } from '../domain/types'
import { DAY_NAMES, mondayOf, todayDate, weekDateRange } from '../domain/dates'
import { prevChain, progressionBadges } from '../domain/progression'
import { convertWeightText } from '../domain/weight'
import { ExerciseCard } from './components/ExerciseCard'
import { useWeightUnit } from './weightUnit'

function loggedDayCount(w: Week): number {
  return w.days.filter((d) => d.exercises.some((e) => e.setReps.some((r) => r != null))).length
}

function WeekDetail({ week, weeks }: { week: Week; weeks: Week[] }) {
  const [editing, setEditing] = useState(false)
  const unit = useWeightUnit()
  const badges = useMemo(() => progressionBadges(week, prevChain(week, weeks)), [week, weeks])
  const days = week.days.filter((d) => d.exercises.length > 0)

  return (
    <motion.div
      className={editing ? 'week-detail editing' : 'week-detail'}
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ type: 'spring', stiffness: 320, damping: 34 }}
    >
      <div className="detail-tools">
        <span className="detail-note">
          {editing
            ? `Editing Week ${week.weekNumber} · ${weekDateRange(week)}. Changes save automatically.`
            : `${loggedDayCount(week)} of ${days.length} days started`}
        </span>
        <button type="button" className={editing ? 'toggle on' : 'toggle'} onClick={() => setEditing(!editing)}>
          {editing ? 'Done' : 'Edit logs'}
        </button>
      </div>
      {days.map((day) => (
        <div key={day.dayOfWeek} className="detail-day">
          <div className="detail-day-head">
            <h4>{DAY_NAMES[day.dayOfWeek]}</h4>
            {day.split && <span className="split-tag">{day.split}</span>}
          </div>
          {editing
            ? day.exercises.map((ex) => (
                <ExerciseCard key={ex.id} weekId={week.id} ex={ex} badge={badges.get(ex.id)} editable startFolded={false} />
              ))
            : day.exercises.map((ex) => {
                const b = badges.get(ex.id)
                const logged = ex.setReps.filter((r) => r != null)
                return (
                  <div key={ex.id} className={logged.length > 0 ? 'detail-row' : 'detail-row skipped'}>
                    <span className="detail-name">
                      {ex.name}
                      {b?.progress && (
                        <>
                          <span className="mini-badge" aria-hidden>
                            ↑
                          </span>
                          <span className="sr-only"> (add weight)</span>
                        </>
                      )}
                    </span>
                    <span className="detail-reps">
                      {logged.length > 0
                        ? ex.setReps.map((r, i) => (
                            <span key={i}>
                              {i > 0 && ' · '}
                              {r ?? <span className="detail-miss">–</span>}
                            </span>
                          ))
                        : 'Not logged'}
                    </span>
                    {ex.weightText && <span className="detail-wt">{convertWeightText(ex.weightText, ex.weightUnit, unit)}</span>}
                  </div>
                )
              })}
        </div>
      ))}
    </motion.div>
  )
}

export function HistoryScreen() {
  const weeks = useLiveQuery(() => db.weeks.orderBy('id').toArray(), [])
  const [openId, setOpenId] = useState<string | null>(null)

  if (!weeks || weeks.length === 0) return null

  const thisWeekId = mondayOf(todayDate())
  const byMeso = new Map<number, Week[]>()
  for (const w of [...weeks].reverse()) {
    if (!w.days.some((day) => day.exercises.length > 0)) continue
    const list = byMeso.get(w.mesoNumber) ?? []
    list.push(w)
    byMeso.set(w.mesoNumber, list)
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>History</h1>
      </header>
      {byMeso.size === 0 && (
        <div className="empty-state">
          <p className="empty-big">No workouts yet</p>
        </div>
      )}
      {[...byMeso.entries()].map(([meso, mesoWeeks]) => (
        <section key={meso} className="meso-group">
          <h2 className="meso-title">Mesocycle {meso}</h2>
          {mesoWeeks.map((w) => (
            <div key={w.id} className="week-item">
              <button
                type="button"
                className="week-row"
                aria-expanded={openId === w.id}
                onClick={() => setOpenId(openId === w.id ? null : w.id)}
              >
                <span className="week-row-text">
                  <span className="week-row-label">
                    Week {w.weekNumber}
                    {w.id === thisWeekId && <span className="current-tag">Current</span>}
                    {w.id > thisWeekId && <span className="current-tag">Upcoming</span>}
                  </span>
                  <span className="week-row-range">
                    {weekDateRange(w)} · {loggedDayCount(w)} of {w.days.filter((d) => d.exercises.length > 0).length} days
                    started
                  </span>
                </span>
                <svg className="chevron" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                  <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <AnimatePresence initial={false}>
                {openId === w.id && <WeekDetail key="detail" week={w} weeks={weeks} />}
              </AnimatePresence>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
