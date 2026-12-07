// Auto backup engine: watches the weeks table, debounces, ships exportData()
// to Google Drive. All state lives in one db.meta row so the UI can render it
// with the usual useLiveQuery pattern. Never throws into callers — failures
// land in the state row as needsSignIn / lastError and are retried later.

import { liveQuery } from 'dexie'
import { db } from '../db/db'
import { ensureRolledOver, exportData, importData, validateImport } from '../db/repo'
import { todayDate } from '../domain/dates'
import type { Week } from '../domain/types'
import {
  AuthError,
  downloadBackup,
  findBackupFile,
  getToken,
  isNotFound,
  revokeToken,
  uploadBackup,
  type RemoteBackup,
} from './drive'

export interface DriveState {
  connected: boolean
  fileId: string | null
  /** exportedAtMs of the last successful upload; 0 = never */
  lastBackupAtMs: number
  needsSignIn: boolean
  lastError: string | null
}

const META_KEY = 'driveBackup'
const DEFAULT_STATE: DriveState = {
  connected: false,
  fileId: null,
  lastBackupAtMs: 0,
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

let running = false

export async function backupNow(): Promise<void> {
  if (running) return // a mutation during the run re-triggers via liveQuery, nothing is lost
  running = true
  try {
    const st = await getDriveState()
    if (!st.connected) return
    const data = await exportData()
    if (!isDirty(data.weeks, st.lastBackupAtMs)) return
    if (!navigator.onLine) return // the 'online' listener reschedules
    const token = await getToken(false)
    let fileId = st.fileId ?? (await findBackupFile(token))?.fileId ?? null
    try {
      fileId = await uploadBackup(token, fileId, data)
    } catch (e) {
      // remote file deleted via Drive's "manage app data" — recreate once
      if (!isNotFound(e) || !fileId) throw e
      fileId = await uploadBackup(token, null, data)
    }
    await patchState({ fileId, lastBackupAtMs: data.exportedAtMs, needsSignIn: false, lastError: null })
  } catch (e) {
    await patchState({
      needsSignIn: e instanceof AuthError,
      lastError: e instanceof Error ? e.message : String(e),
    })
  } finally {
    running = false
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
  const token = await getToken(true)
  const remote = await findBackupFile(token)
  await patchState({ connected: true, fileId: remote?.fileId ?? null, needsSignIn: false, lastError: null })
  return remote
}

export async function reconnectDrive(): Promise<void> {
  await getToken(true)
  await patchState({ needsSignIn: false, lastError: null })
  await backupNow()
}

export async function disconnectDrive(): Promise<void> {
  revokeToken()
  await db.meta.put({ key: META_KEY, value: DEFAULT_STATE })
}

export interface FetchedBackup {
  weeks: Week[]
  exportedAtMs: number | null
  fileId: string
}

/** Download + validate the Drive backup. Returns null if none exists. */
export async function fetchRemoteBackup(): Promise<FetchedBackup | null> {
  const token = await getToken(true)
  const remote = await findBackupFile(token)
  if (!remote) return null
  const parsed = await downloadBackup(token, remote.fileId)
  const weeks = validateImport(parsed)
  return { weeks, exportedAtMs: remote.exportedAtMs, fileId: remote.fileId }
}

/** Replace local data with the fetched backup. Caller confirms + takes the local safety export first. */
export async function applyDriveRestore(r: FetchedBackup): Promise<void> {
  await importData(r.weeks)
  await patchState({
    connected: true,
    fileId: r.fileId,
    // local now equals remote; stamping with the remote's export time keeps it clean
    lastBackupAtMs: r.exportedAtMs ?? Date.now(),
    needsSignIn: false,
    lastError: null,
  })
  // regenerate the current week if the backup is from a previous training week
  await ensureRolledOver(todayDate())
}
