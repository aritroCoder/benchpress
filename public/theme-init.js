// Apply the saved appearance before the app bundle loads.
(() => {
  let preference
  try {
    preference = localStorage.getItem('benchpress.theme')
  } catch {
    // The device preference still works when storage is unavailable.
  }
  const root = document.documentElement
  const explicit = preference === 'light' || preference === 'dark'
  root.dataset.themePreference = explicit ? preference : 'system'
  root.dataset.theme = explicit ? preference : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
})()
