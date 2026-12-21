// Auto backup engine: watches the weeks table, debounces, ships exportData()
// to Google Drive. All state lives in one db.meta row so the UI can render it
// with the usual useLiveQuery pattern. Never throws into callers — failures
// land in the state row as needsSignIn / conflict / lastError and are retried later.

import { liveQuery } from 'dexie'
import { db } from '../db/db'
import { ensureRolledOver, exportData, importData, MAX_BACKUP_BYTES, validateImport } from '../db/repo'
import { todayDate } from '../domain/dates'
import type { Week } from '../domain/types'
import {
  AuthError,
  downloadBackup,
  findBackupFile,
  forgetToken,
  getAccount,
  getToken,
  hasSession,
  revokeToken,
  uploadBackup,
  type RemoteBackup,
} from './drive'

export interface DriveState {
  connected: boolean
  fileId: string | null
  /** local-clock time of the last upload/restore; edits at or after it are unsaved. 0 = never */
  lastBackupAtMs: number
  /** the remote file's exportedAtMs as of our last upload/restore; any other value = another device wrote it */
  remoteExportedAtMs: number | null
  /** Google account the backup is bound to (Drive permissionId) */
  accountId: string | null
  accountEmail: string | null
  /** Drive holds a backup this device hasn't seen; auto backup waits for the user to pick a side */
  conflict: boolean
  needsSignIn: boolean
  lastError: string | null
}

const META_KEY = 'driveBackup'
const DEFAULT_STATE: DriveState = {
  connected: false,
  fileId: null,
  lastBackupAtMs: 0,
  remoteExportedAtMs: null,
  accountId: null,
  accountEmail: null,
  conflict: false,
  needsSignIn: false,
  lastError: null,
}

export async function getDriveState(): Promise<DriveState> {
  const row = await db.meta.get(META_KEY)
  return { ...DEFAULT_STATE, ...(row?.value as Partial<DriveState> | undefined) }
}

async function patchState(patch: Partial<DriveState>): Promise<void> {
  await db.transaction('rw', db.meta, async () => {
    const row = await db.meta.get(META_KEY)
    await db.meta.put({ key: META_KEY, value: { ...DEFAULT_STATE, ...(row?.value as object | undefined), ...patch } })
  })
}

/** `>=` (not `>`) so a mutation landing in the same millisecond as an export isn't lost. */
export function isDirty(weeks: Pick<Week, 'updatedAt'>[], lastBackupAtMs: number): boolean {
  return weeks.some((w) => w.updatedAt >= lastBackupAtMs)
}

let verifiedToken: string | null = null

/** A token for the account the backup is bound to; binds on first use (incl. pre-binding installs). */
async function accountToken(interactive: boolean): Promise<string> {
  const token = await getToken(interactive)
  if (token === verifiedToken) return token
  const account = await getAccount(token)
  const st = await getDriveState()
  if (st.accountId && st.accountId !== account.id) {
    forgetToken()
    throw new AuthError(
      `Signed in as ${account.email}, but this device backs up to ${st.accountEmail ?? 'another account'}. Disconnect first to switch accounts.`,
    )
  }
  if (!st.accountId) await patchState({ accountId: account.id, accountEmail: account.email })
  verifiedToken = token
  return token
}

/** `force` overwrites the Drive copy even if another device wrote it (user chose this device's data). */
export async function backupNow(force = false): Promise<void> {
  // Other tabs/PWA windows share this IndexedDB and get the same change events, so they back up at the
  // same moment; unserialized, one sees the other's fresh upload as "another device" and pauses.
  // Queued runs re-read state, so a duplicate finds nothing dirty and returns.
  // ponytail: browsers without Web Locks run unserialized and can still hit the false conflict
  await (navigator.locks ? navigator.locks.request('benchpress-drive-backup', () => runBackup(force)) : runBackup(force))
}

async function runBackup(force: boolean): Promise<void> {
  try {
    const st = await getDriveState()
    if (!st.connected || (st.conflict && !force)) return
    const data = await exportData()
    if (!force && !isDirty(data.weeks, st.lastBackupAtMs)) return
    if (!navigator.onLine) return // the 'online' listener reschedules
    // force only comes from a tap, so it may open the sign-in popup
    const token = await accountToken(force)
    const remote = await findBackupFile(token)
    // ponytail: check-then-write, two devices uploading within the same second can still race
    if (!force && remote && remote.exportedAtMs !== (st.remoteExportedAtMs ?? st.lastBackupAtMs)) {
      await patchState({ conflict: true, needsSignIn: false, lastError: null })
      return
    }
    const fileId = await uploadBackup(token, remote?.fileId ?? null, data)
    await patchState({
      fileId,
      lastBackupAtMs: data.exportedAtMs,
      remoteExportedAtMs: data.exportedAtMs,
      conflict: false,
      needsSignIn: false,
      lastError: null,
    })
  } catch (e) {
    await patchState({
      needsSignIn: e instanceof AuthError,
      lastError: e instanceof Error ? e.message : String(e),
    })
  }
}

const DEBOUNCE_MS = 20_000
let started = false
let timer: ReturnType<typeof setTimeout> | undefined

function schedule(ms: number): void {
  clearTimeout(timer)
  timer = setTimeout(() => void backupNow(), ms)
}

/** Idempotent (StrictMode-safe). No-ops until a state row says connected. */
export function startAutoBackup(): void {
  if (started) return
  started = true
  let first = true
  liveQuery(() => db.weeks.toArray()).subscribe({
    // first emission = app start (catch up quickly), later ones = mutations (debounce)
    next: () => {
      schedule(first ? 3_000 : DEBOUNCE_MS)
      first = false
    },
    error: () => undefined,
  })
  window.addEventListener('online', () => schedule(2_000))
  document.addEventListener('visibilitychange', () => {
    // flush before the OS kills the backgrounded PWA
    if (document.visibilityState === 'hidden') void backupNow()
  })
}

// ---------- connect / disconnect / restore (called from Settings, user gestures) ----------

/** Interactive sign-in. Returns the existing remote backup (if any) so the UI can offer restore. */
export async function connectDrive(): Promise<RemoteBackup | null> {
  const token = await accountToken(true)
  const remote = await findBackupFile(token)
  await patchState({ connected: true, fileId: remote?.fileId ?? null, conflict: false, needsSignIn: false, lastError: null })
  return remote
}

export async function reconnectDrive(): Promise<void> {
  if (!hasSession()) forgetToken() // a still-valid hourly token would otherwise skip the sign-in that creates a session
  await accountToken(true)
  await patchState({ needsSignIn: false, lastError: null })
  await backupNow()
}

/** Resolves false when Google didn't confirm revocation — the UI points the user at their account settings. */
export async function disconnectDrive(): Promise<boolean> {
  verifiedToken = null
  const revoked = await revokeToken()
  await db.meta.put({ key: META_KEY, value: DEFAULT_STATE })
  return revoked
}

export interface FetchedBackup {
  weeks: Week[]
  exportedAtMs: number | null
  fileId: string
}

/** Download + validate the Drive backup (`known` = the file the user was already shown). Null if none exists. */
export async function fetchRemoteBackup(known?: RemoteBackup): Promise<FetchedBackup | null> {
  const token = await accountToken(true)
  const remote = known ?? (await findBackupFile(token))
  if (!remote) return null
  if (remote.sizeBytes > MAX_BACKUP_BYTES) throw new Error('invalid backup: file too large')
  const weeks = validateImport(await downloadBackup(token, remote.fileId))
  return { weeks, exportedAtMs: remote.exportedAtMs, fileId: remote.fileId }
}

/** Replace local data with the validated Drive backup after the user confirms. */
export async function applyDriveRestore(r: FetchedBackup): Promise<void> {
  const restoredAt = Date.now()
  await importData(r.weeks)
  await patchState({
    connected: true,
    fileId: r.fileId,
    // local clock, never the remote stamp: a clock-ahead device's stamp would mask later edits
    lastBackupAtMs: restoredAt,
    remoteExportedAtMs: r.exportedAtMs,
    conflict: false,
    needsSignIn: false,
    lastError: null,
  })
  // regenerate the current week if the backup is from a previous training week
  await ensureRolledOver(todayDate())
}
