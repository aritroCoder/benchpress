import React from 'react'
import ReactDOM from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import '@fontsource-variable/inter'
import { App } from './ui/App'
import './styles.css'

registerSW({
  immediate: true,
  // the installed PWA is usually resumed from memory, not relaunched, and browsers
  // only check for a new sw.js on navigation — so also check on every return to foreground
  onRegisteredSW(_url, reg) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) reg?.update().catch(() => undefined)
    })
  },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
