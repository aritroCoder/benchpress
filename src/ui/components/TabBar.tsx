import { motion } from 'motion/react'

export const TABS = ['today', 'week', 'history', 'settings'] as const
export type Tab = (typeof TABS)[number]

const LABELS: Record<Tab, string> = { today: 'Today', week: 'Plan', history: 'History', settings: 'Settings' }

const ICONS: Record<Tab, string> = {
  // dumbbell / clipboard / clock / gear — simple stroke paths in a 24×24 box
  today: 'M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11',
  week: 'M8 4h8m-9 3h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zm2 5h6m-6 4h4',
  history: 'M12 8v4l3 2m6-2a9 9 0 1 1-9-9 9 9 0 0 1 9 9z',
  settings:
    'M10.5 3h3l.5 2.5 1.2.5 2.1-1.4 2.1 2.1L18 8.8l.5 1.2 2.5.5v3l-2.5.5-.5 1.2 1.4 2.1-2.1 2.1-2.1-1.4-1.2.5-.5 2.5h-3l-.5-2.5-1.2-.5-2.1 1.4-2.1-2.1L6 15.2l-.5-1.2-2.5-.5v-3l2.5-.5L6 8.8 4.6 6.7l2.1-2.1L8.8 6l1.2-.5z ' +
    'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0z',
}

export function TabBar({
  tab,
  onSelect,
  settingsDot = false,
}: {
  tab: Tab
  onSelect: (t: Tab) => void
  /** warning dot on the Settings tab (e.g. cloud backup needs attention) */
  settingsDot?: boolean
}) {
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map((t) => (
        <motion.button
          key={t}
          type="button"
          className={t === tab ? 'tab active' : 'tab'}
          whileTap={{ scale: 0.92 }}
          onClick={() => onSelect(t)}
          aria-current={t === tab ? 'page' : undefined}
        >
          <span className="tab-icon">
          {t === tab && <motion.span className="tab-ind" layoutId="tab-ind" transition={{ duration: 0.18, ease: 'easeOut' }} />}
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth={t === tab ? 2.2 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={ICONS[t]} />
          </svg>
          </span>
          {t === 'settings' && settingsDot && <span className="tab-dot" aria-hidden />}
          <span>{LABELS[t]}</span>
          {t === 'settings' && settingsDot && <span className="sr-only">, needs attention</span>}
        </motion.button>
      ))}
    </nav>
  )
}
