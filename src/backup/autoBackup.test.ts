import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { exportData, importData, MAX_BACKUP_BYTES, setRep } from '../db/repo'
import seedData from '../seed/seed.json'
import * as drive from './drive'
import { applyDriveRestore, backupNow, disconnectDrive, fetchRemoteBackup, getDriveState, isDirty } from './autoBackup'

vi.mock('./drive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./drive')>()),
  getToken: vi.fn(),
  getAccount: vi.fn(),
  findBackupFile: vi.fn(),
  uploadBackup: vi.fn(),
  downloadBackup: vi.fn(),
  revokeToken: vi.fn(),
  forgetToken: vi.fn(),
}))
const m = vi.mocked(drive)

let tokenN = 0
const ACCOUNT_A = { id: 'perm-a', email: 'a@example.com' }

async function connectedAs(patch: Record<string, unknown> = {}) {
  await db.meta.put({
    key: 'driveBackup',
    value: { connected: true, accountId: ACCOUNT_A.id, accountEmail: ACCOUNT_A.email, ...patch },
  })
}

beforeEach(async () => {
  await db.delete()
  await db.open()
  const now = Date.now()
  await importData(seedData.map((week) => ({ ...week, createdAt: now, updatedAt: now })))
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { onLine: true })
  // a fresh token per test, so the account check isn't skipped by the verified-token cache
  m.getToken.mockResolvedValue(`token-${++tokenN}`)
  m.getAccount.mockResolvedValue(ACCOUNT_A)
  m.findBackupFile.mockResolvedValue(null)
  m.uploadBackup.mockResolvedValue('file-1')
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
    expect(await getDriveState()).toMatchObject({
      connected: false,
      fileId: null,
      lastBackupAtMs: 0,
      accountId: null,
      conflict: false,
      needsSignIn: false,
      lastError: null,
    })
  })
})

describe('backup engine', () => {
  it('background backups never open a sign-in popup', async () => {
    await connectedAs()
    await backupNow()
    expect(m.getToken).toHaveBeenCalledWith(false)
  })

  it('binds a pre-binding install to the first account it sees, then uploads', async () => {
    await db.meta.put({ key: 'driveBackup', value: { connected: true } })
    await backupNow()
    const st = await getDriveState()
    expect(st).toMatchObject({ accountId: ACCOUNT_A.id, accountEmail: ACCOUNT_A.email, fileId: 'file-1', lastError: null })
    expect(st.remoteExportedAtMs).toBe(st.lastBackupAtMs)
    expect(m.uploadBackup).toHaveBeenCalledOnce()
  })

  it('refuses to upload to a different Google account', async () => {
    await connectedAs()
    m.getAccount.mockResolvedValue({ id: 'perm-b', email: 'b@example.com' })
    await backupNow()
    expect(m.uploadBackup).not.toHaveBeenCalled()
    expect(m.forgetToken).toHaveBeenCalled()
    const st = await getDriveState()
    expect(st.needsSignIn).toBe(true)
    expect(st.lastError).toMatch(/b@example\.com.*a@example\.com/)
    expect(st.accountId).toBe(ACCOUNT_A.id)
  })

  it('does not overwrite a backup another device wrote, until the user forces it', async () => {
    await connectedAs({ remoteExportedAtMs: 100, lastBackupAtMs: 100 })
    m.findBackupFile.mockResolvedValue({ fileId: 'remote-1', exportedAtMs: 200, sizeBytes: 10 })

    await backupNow()
    expect(m.uploadBackup).not.toHaveBeenCalled()
    expect((await getDriveState()).conflict).toBe(true)

    await backupNow() // paused while in conflict
    expect(m.uploadBackup).not.toHaveBeenCalled()

    await backupNow(true)
    expect(m.getToken).toHaveBeenLastCalledWith(true) // the user's tap may need to sign in again
    expect(m.uploadBackup).toHaveBeenCalledWith(expect.any(String), 'remote-1', expect.anything())
    expect((await getDriveState()).conflict).toBe(false)
  })

  it("a run queued behind another tab's backup reads its upload as ours, not a conflict", async () => {
    await connectedAs({ remoteExportedAtMs: 100, lastBackupAtMs: 100 })
    let release!: () => Promise<void>
    const request = vi.fn((_name: string, cb: () => Promise<void>) => new Promise<void>((r) => (release = () => cb().then(r))))
    vi.stubGlobal('navigator', { onLine: true, locks: { request } })
    const queued = backupNow()
    expect(request).toHaveBeenCalledWith('benchpress-drive-backup', expect.any(Function))

    // the other tab, holding the lock, uploads and records it in the shared state
    const otherTabStamp = Date.now() + 1
    await connectedAs({ remoteExportedAtMs: otherTabStamp, lastBackupAtMs: otherTabStamp })
    m.findBackupFile.mockResolvedValue({ fileId: 'remote-1', exportedAtMs: otherTabStamp, sizeBytes: 10 })

    await release()
    await queued
    expect((await getDriveState()).conflict).toBe(false)
    expect(m.uploadBackup).not.toHaveBeenCalled()
  })

  it('overwrites its own last upload without asking', async () => {
    await connectedAs({ remoteExportedAtMs: 100, lastBackupAtMs: 100 })
    m.findBackupFile.mockResolvedValue({ fileId: 'remote-1', exportedAtMs: 100, sizeBytes: 10 })
    await backupNow()
    expect(m.uploadBackup).toHaveBeenCalledWith(expect.any(String), 'remote-1', expect.anything())
  })

  it("a restored backup's future timestamp doesn't mask later edits", async () => {
    await connectedAs()
    const future = Date.now() + 1e9
    const { weeks } = await exportData()
    await applyDriveRestore({ weeks, exportedAtMs: future, fileId: 'remote-1' })
    const st = await getDriveState()
    expect(st.lastBackupAtMs).toBeLessThanOrEqual(Date.now())
    expect(st.remoteExportedAtMs).toBe(future)

    await new Promise((r) => setTimeout(r, 2))
    const ex = weeks[0].days.flatMap((d) => d.exercises)[0]
    await setRep(weeks[0].id, ex.id, 0, 8)
    m.findBackupFile.mockResolvedValue({ fileId: 'remote-1', exportedAtMs: future, sizeBytes: 10 })
    await backupNow()
    expect(m.uploadBackup).toHaveBeenCalledOnce()
  })

  it('rejects an oversized Drive backup without downloading it', async () => {
    await connectedAs()
    const remote = { fileId: 'remote-1', exportedAtMs: 1, sizeBytes: MAX_BACKUP_BYTES + 1 }
    await expect(fetchRemoteBackup(remote)).rejects.toThrow(/too large/)
    expect(m.downloadBackup).not.toHaveBeenCalled()
  })

  it('disconnect clears state and reports whether Google revoked access', async () => {
    await connectedAs({ fileId: 'remote-1' })
    m.revokeToken.mockResolvedValue(false)
    expect(await disconnectDrive()).toBe(false)
    expect(await getDriveState()).toMatchObject({ connected: false, accountId: null, fileId: null })
  })
})
