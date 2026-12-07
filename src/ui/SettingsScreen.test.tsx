// @vitest-environment jsdom

import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import * as backup from '../backup/autoBackup'
import { db } from '../db/db'
import { SettingsScreen } from './SettingsScreen'

it('asks for confirmation on click before fetching the Drive backup', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const fetchBackup = vi.spyOn(backup, 'fetchRemoteBackup').mockResolvedValue(null)
  try {
    await db.meta.put({ key: 'driveBackup', value: { connected: true } })
    await act(async () => root.render(<SettingsScreen theme="system" onThemeChange={() => {}} />))
    const restore = await vi.waitFor(() => {
      const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Restore from Drive…')
      if (!button) throw new Error('Waiting for Drive settings')
      return button
    })

    act(() => restore.click())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(fetchBackup).not.toHaveBeenCalled()

    await act(async () => {
      restore.click()
      expect(confirm).toHaveBeenCalledTimes(2)
    })
    expect(fetchBackup).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role=status]')?.textContent).toBe('No backup found in Drive.')
  } finally {
    act(() => root.unmount())
    await db.meta.delete('driveBackup')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
