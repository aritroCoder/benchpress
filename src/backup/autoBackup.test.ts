import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { ensureSeeded, exportData, setRep } from '../db/repo'
import { getDriveState, isDirty } from './autoBackup'

beforeEach(async () => {
  await db.delete()
  await db.open()
})

describe('backup dirty check', () => {
  it('compares max updatedAt against the last-backup stamp', () => {
    const weeks = [{ updatedAt: 100 }, { updatedAt: 200 }]
    expect(isDirty(weeks, 0)).toBe(true) // never backed up
    expect(isDirty(weeks, 201)).toBe(false) // backed up after the last mutation
    expect(isDirty(weeks, 200)).toBe(true) // same-ms mutation must not be lost (>= not >)
    expect(isDirty([], 0)).toBe(false) // nothing to back up
  })

  it('a logged rep makes a clean export dirty again', async () => {
    await ensureSeeded()
    const before = await exportData()
    expect(isDirty(before.weeks, before.exportedAtMs + 1)).toBe(false)

    await new Promise((r) => setTimeout(r, 2)) // ensure the clock passes the stamp
    const week = before.weeks[0]
    const ex = week.days.flatMap((d) => d.exercises)[0]
    await setRep(week.id, ex.id, 0, 8)

    const after = await exportData()
    expect(isDirty(after.weeks, before.exportedAtMs + 1)).toBe(true)
  })

  it('drive state defaults to disconnected', async () => {
    expect(await getDriveState()).toEqual({
      connected: false,
      fileId: null,
      lastBackupAtMs: 0,
      needsSignIn: false,
      lastError: null,
    })
  })
})
