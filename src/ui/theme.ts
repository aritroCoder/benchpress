import { useLayoutEffect, useState } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'

export function useTheme() {
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = document.documentElement.dataset.themePreference
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  })

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.themePreference = theme
    const colorScheme = document.querySelector('meta[name="theme-color"]')
    const apply = (dark: boolean) => {
      root.dataset.theme = dark ? 'dark' : 'light'
      colorScheme?.setAttribute('content', getComputedStyle(root).backgroundColor)
    }

    if (theme === 'system') {
      const device = matchMedia('(prefers-color-scheme: dark)')
      const update = () => apply(device.matches)
      update()
      device.addEventListener('change', update)
      return () => device.removeEventListener('change', update)
    }
    apply(theme === 'dark')
  }, [theme])

  function chooseTheme(next: ThemePreference) {
    setTheme(next)
    try {
      localStorage.setItem('benchpress.theme', next)
    } catch {
      // Keep the choice active for this session when storage is unavailable.
    }
  }

  return { theme, chooseTheme }
}
