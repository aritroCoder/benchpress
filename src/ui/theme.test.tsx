// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SettingsScreen } from './SettingsScreen'
import { useTheme } from './theme'

vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => undefined }))

const bootstrap = new Function(
  'document', 'localStorage', 'matchMedia',
  readFileSync('public/theme-init.js', 'utf8'),
)

function SettingsWithTheme() {
  const { theme, chooseTheme } = useTheme()
  return <SettingsScreen theme={theme} onThemeChange={chooseTheme} />
}

it('tracks the system by default, keeps explicit choices across startup, and resumes tracking when selected', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const device = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => device)
  const container = document.createElement('div')
  const styles = document.createElement('style')
  styles.textContent = readFileSync('src/styles.css', 'utf8')
  document.head.append(styles)
  const html = document.documentElement
  document.body.append(container)
  const root = createRoot(container)
  const option = (theme: string) => container.querySelector<HTMLInputElement>(`input[name="theme"][value="${theme}"]`)!
  const color = (name: string) => getComputedStyle(html).getPropertyValue(name).trim()
  const changeDevice = (dark: boolean) => act(() => {
    device.matches = dark
    device.dispatchEvent(new Event('change'))
  })

  try {
    bootstrap(document, localStorage, matchMedia)
    act(() => root.render(<SettingsWithTheme />))
    expect(option('system').checked).toBe(true)
    expect(html.dataset.theme).toBe('light')
    expect(color('--bg')).toBe('#faf7f2')
    changeDevice(true)
    expect(html.dataset.theme).toBe('dark')
    expect(color('--bg')).toBe('#0a0a0b')
    expect(color('--accent')).toBe('#c8f542')

    act(() => option('light').click())
    expect(html.dataset.theme).toBe('light')
    expect(color('--surface')).toBe('#ffffff')
    expect(color('--accent')).toBe('#a84c25')
    changeDevice(false)
    changeDevice(true)
    expect(html.dataset.theme).toBe('light')

    changeDevice(false)
    act(() => option('dark').click())
    expect(html.dataset.theme).toBe('dark')
    expect(localStorage.getItem('benchpress.theme')).toBe('dark')
    bootstrap(document, localStorage, matchMedia)
    expect(html.dataset.theme).toBe('dark')
    expect(html.dataset.themePreference).toBe('dark')

    act(() => option('system').click())
    expect(html.dataset.theme).toBe('light')
    changeDevice(true)
    expect(html.dataset.theme).toBe('dark')
  } finally {
    act(() => root.unmount())
    container.remove()
    styles.remove()
    localStorage.removeItem('benchpress.theme')
    delete html.dataset.theme
    delete html.dataset.themePreference
    vi.unstubAllGlobals()
  }
})
