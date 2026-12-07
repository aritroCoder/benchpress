import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import type { Exercise, Week } from '../domain/types'
import { DAY_ABBR, DAY_NAMES, dayOfWeekMon0, mondayOf, todayDate, weekDateRange } from '../domain/dates'
import { prevChain, progressionBadges } from '../domain/progression'
import { ExerciseCard } from './components/ExerciseCard'

function DayPage({ week, weeks, dayIdx, editable }: { week: Week; weeks: Week[]; dayIdx: number; editable: boolean }) {
  const badges = useMemo(() => progressionBadges(week, prevChain(week, weeks)), [week, weeks])
  const day = week.days[dayIdx]
  const isRest = day.exercises.length === 0
  // Up next = the exercise the lifter is on until it's finished, then the next unfinished one in plan order.
  const [onExId, setOnExId] = useState<string>()
  const open = (e: Exercise) => e.setReps.some((r) => r == null)
  const onIdx = day.exercises.findIndex((e) => e.id === onExId)
  const started = (e: Exercise) => open(e) && e.setReps.some((r) => r != null)
  const nextExId = (
    onIdx >= 0
      ? (day.exercises.slice(onIdx).find(open) ?? day.exercises.find(open))
      : (day.exercises.find(started) ?? day.exercises.find(open))
  )?.id

  // reopening a partly logged day: bring the next set into view if it would sit below the tab bar
  const pageRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!day.exercises.some((e) => e.setReps.some((r) => r != null))) return
    const row = pageRef.current?.querySelector('.set-row.next')
    const card = row?.closest('.card')
    if (!row || !card) return
    const top = (document.querySelector('.day-chips')?.getBoundingClientRect().height ?? 0) + 8
    const bottom = (document.querySelector('.tabbar')?.getBoundingClientRect().top ?? window.innerHeight) - 8
    const r = row.getBoundingClientRect()
    if (r.bottom <= bottom) return
    // keep the exercise title in view when title and row fit together, else just land the row
    const c = card.getBoundingClientRect()
    const dy = r.bottom - c.top <= bottom - top ? c.top - top : r.bottom - bottom
    window.scrollTo({ top: window.scrollY + dy })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="day-page" ref={pageRef}>
      {isRest ? (
        <div className="empty-state">
          <p className="empty-big">{day.split.toLowerCase() === 'rest' ? 'Rest day' : 'Nothing planned'}</p>
          <p className="empty-sub">
            {day.split.toLowerCase() === 'rest' ? 'Recovery is training too.' : 'Add exercises in the Plan tab.'}
          </p>
        </div>
      ) : (
        day.exercises.map((ex) => (
          <ExerciseCard
            key={ex.id}
            weekId={week.id}
            ex={ex}
            badge={badges.get(ex.id)}
            editable={editable}
            autofillWeight
            current={editable && ex.id === nextExId}
            onInteract={() => setOnExId(ex.id)}
          />
        ))
      )}
    </div>
  )
}

export function TodayScreen({ goPlan }: { goPlan: () => void }) {
  const weeks = useLiveQuery(() => db.weeks.orderBy('id').toArray(), [])
  const today = todayDate()
  const [dayIdx, setDayIdx] = useState(() => dayOfWeekMon0(today))
  const dirRef = useRef(0)

  if (!weeks || weeks.length === 0) return null

  const activeId = mondayOf(today)
  const activeWeek = weeks.find((w) => w.id === activeId)
  const latest = weeks[weeks.length - 1]
  // Sunday-gap fallback: no week contains today → preview the upcoming week read-only
  const week = activeWeek ?? latest
  const previewMode = !activeWeek
  const isSunday = dayOfWeekMon0(today) === 6
  const nextWeekReady = activeWeek != null && latest.id > activeWeek.id

  const go = (n: number) => {
    if (n < 0 || n > 6 || n === dayIdx) return
    dirRef.current = n > dayIdx ? 1 : -1
    setDayIdx(n)
    window.scrollTo({ top: 0 })
  }

  const todayIdx = dayOfWeekMon0(today)
  const day = week.days[dayIdx]

  return (
    <div className="screen">
      <header className="today-head">
        <h1>
          {!previewMode && dayIdx === todayIdx ? 'Today' : DAY_NAMES[dayIdx]}
          {day.split && ` · ${day.split}`}
        </h1>
        <p className="eyebrow">Week {week.weekNumber} · {weekDateRange(week)}</p>
      </header>

      <nav className="day-chips" aria-label="Day of week">
        {week.days.map((d, i) => {
          const isToday = !previewMode && i === todayIdx
          const logged = d.exercises.some((e) => e.setReps.some((r) => r != null))
          const done = d.exercises.length > 0 && d.exercises.every((e) => e.setReps.every((r) => r != null))
          return (
            <button
              key={i}
              type="button"
              className={`chip${i === dayIdx ? ' active' : ''}${isToday ? ' today' : ''}`}
              onClick={() => go(i)}
              aria-pressed={i === dayIdx}
              aria-current={isToday ? 'date' : undefined}
              aria-label={`${DAY_NAMES[i]}${d.split ? `, ${d.split}` : ''}${isToday ? ', today' : ''}${done ? ', all sets logged' : logged ? ', partly logged' : ''}`}
            >
              {i === dayIdx && (
                <motion.span className="chip-ind" layoutId="chip-ind" transition={{ duration: 0.18, ease: 'easeOut' }} />
              )}
              <span className="chip-day">{isToday ? 'Today' : DAY_ABBR[i]}</span>
              <span className="chip-split">{d.split}</span>
              {done ? (
                <svg className="chip-mark done" viewBox="0 0 12 12" aria-hidden>
                  <path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <span className={logged ? 'chip-mark on' : 'chip-mark'} />
              )}
            </button>
          )
        })}
      </nav>

      {previewMode && (
        <div className="banner">
          <span>
            Next week starts Monday. <strong>View only until then.</strong>
          </span>
        </div>
      )}
      {nextWeekReady && isSunday && (
        <button type="button" className="banner banner-action" onClick={goPlan}>
          <span>
            Next week is ready → <strong>plan it</strong>
          </span>
        </button>
      )}

      <div className="pager">
        <motion.div
          key={`${week.id}:${dayIdx}`}
          initial={{ x: dirRef.current * 10, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          drag="x"
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.1}
          dragSnapToOrigin
          onDragEnd={(_, info) => {
            if (info.offset.x < -56) go(dayIdx + 1)
            else if (info.offset.x > 56) go(dayIdx - 1)
          }}
        >
          <DayPage week={week} weeks={weeks} dayIdx={dayIdx} editable={!previewMode} />
        </motion.div>
      </div>
    </div>
  )
}
