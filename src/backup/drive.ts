// Google Drive appDataFolder transport: GIS code-flow sign-in through our token
// broker (server/auth.mjs) + the few Drive REST calls we need, via plain fetch.

import type { ExportData } from '../db/repo'

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const FILE_NAME = 'benchpress-backup.json'
const FILES_URL = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'
const ABOUT_URL = 'https://www.googleapis.com/drive/v3/about'
/** Broker-sealed refresh token: opaque here, only the broker can open it. */
const SESSION_KEY = 'benchpress.driveSession'

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initCodeClient(cfg: {
            client_id: string
            scope: string
            ux_mode: 'popup'
            include_granted_scopes?: boolean
            prompt?: string
            callback: (r: { code?: string; scope?: string; error?: string }) => void
            error_callback?: (e: { type: string }) => void
          }): { requestCode(): void }
        }
      }
    }
  }
}

/** Failures fixed by the user tapping "Reconnect" (expired session, blocked popup, 401…). */
export class AuthError extends Error {}

class DriveError extends Error {
  constructor(public status: number) {
    super(`Drive request failed (${status})`)
  }
}

let gsiLoading: Promise<void> | null = null

/** Inject the GIS script on first use only, so the offline PWA never loads it unless backup is on. */
function loadGsi(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve()
  gsiLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      gsiLoading = null
      reject(new AuthError('could not load Google sign-in'))
    }
    document.head.append(s)
  })
  return gsiLoading
}

let cached: { token: string; expiresAt: number } | null = null
/** bumped on disconnect so a sign-in still in flight can't repopulate the cache */
let epoch = 0

interface BrokerTokens {
  accessToken: string
  expiresIn: number
  session?: string
}

/** 401 = the grant is gone (revoked, expired, forged session) → sign in again. */
async function broker<T>(body: Record<string, string>): Promise<T> {
  const url = import.meta.env.VITE_AUTH_URL
  if (!url) throw new Error('VITE_AUTH_URL is not set')
  let res: Response
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new Error('sign-in server unreachable')
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string }
  if (res.status === 401) throw new AuthError('Google sign-in expired')
  if (json.error === 'scope_denied') throw new AuthError('Drive access was not granted')
  if (!res.ok) throw new Error(`sign-in server error (${json.error ?? res.status})`)
  return json as T
}

function remember(t: BrokerTokens, myEpoch: number): string {
  if (myEpoch !== epoch) throw new AuthError('disconnected')
  cached = { token: t.accessToken, expiresAt: Date.now() + Number(t.expiresIn || 3600) * 1000 }
  if (t.session) localStorage.setItem(SESSION_KEY, t.session)
  return t.accessToken
}

/** False = this device can't renew in the background (connected before the broker, or Google issued no refresh token). */
export const hasSession = (): boolean => localStorage.getItem(SESSION_KEY) != null

let refreshing: Promise<string> | null = null

/**
 * Access tokens last ~1h. With a broker session they renew silently, so background
 * callers keep working; without one (never connected, or revoked) background callers
 * get an AuthError and only an interactive call (user gesture) opens the sign-in popup.
 */
export async function getToken(interactive: boolean): Promise<string> {
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token
  const session = localStorage.getItem(SESSION_KEY)
  if (session) {
    const myEpoch = epoch
    refreshing ??= broker<BrokerTokens>({ action: 'refresh', session })
      .then((t) => remember(t, myEpoch))
      .finally(() => (refreshing = null))
    try {
      return await refreshing
    } catch (e) {
      if (!(e instanceof AuthError) || myEpoch !== epoch) throw e
      localStorage.removeItem(SESSION_KEY)
      if (!interactive) throw e
    }
  } else if (!interactive) {
    throw new AuthError('Google sign-in needed')
  }
  await loadGsi()
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID
  if (!clientId) throw new Error('VITE_GOOGLE_CLIENT_ID is not set')
  const myEpoch = epoch
  const code = await new Promise<string>((resolve, reject) => {
    window
      .google!.accounts.oauth2.initCodeClient({
        client_id: clientId,
        scope: SCOPE,
        ux_mode: 'popup',
        include_granted_scopes: false,
        // ponytail: GIS doesn't document `prompt` for the code client. Without forced consent Google
        // issues a refresh token only on an account's first grant, so a second device may get
        // none and falls back to hourly reconnects. Upgrade: own redirect flow with prompt=consent.
        prompt: 'consent',
        callback: (r) => {
          if (!r.code) reject(new AuthError(r.error ?? 'sign-in failed'))
          // granular consent lets the user untick the Drive checkbox
          else if (r.scope && !r.scope.split(' ').includes(SCOPE)) reject(new AuthError('Drive access was not granted'))
          else resolve(r.code)
        },
        error_callback: (e) => reject(new AuthError(e.type)),
      })
      .requestCode()
  })
  return remember(await broker<BrokerTokens>({ action: 'exchange', code }), myEpoch)
}

/** Drop the token and session (e.g. signed in with the wrong account) so the next interactive call asks again. */
export function forgetToken(): void {
  cached = null
  const session = localStorage.getItem(SESSION_KEY)
  localStorage.removeItem(SESSION_KEY)
  if (session) void broker({ action: 'revoke', session }).catch(() => undefined)
}

/** Resolves true only if Google confirmed the grant was revoked. */
export async function revokeToken(): Promise<boolean> {
  epoch++
  cached = null
  const session = localStorage.getItem(SESSION_KEY)
  localStorage.removeItem(SESSION_KEY)
  if (!session) return false
  try {
    return (await broker<{ revoked: boolean }>({ action: 'revoke', session })).revoked === true
  } catch {
    return false
  }
}

async function driveFetch(token: string, url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${token}` },
  })
  if (res.status === 401) {
    cached = null
    throw new AuthError('Drive session expired')
  }
  if (!res.ok) throw new DriveError(res.status)
  return res
}

export interface DriveAccount {
  /** stable per Google account */
  id: string
  email: string
}

export async function getAccount(token: string): Promise<DriveAccount> {
  const url = `${ABOUT_URL}?fields=${encodeURIComponent('user(permissionId,emailAddress)')}`
  const body = (await (await driveFetch(token, url)).json()) as { user?: { permissionId?: string; emailAddress?: string } }
  if (!body.user?.permissionId) throw new Error('could not identify the Google account')
  return { id: body.user.permissionId, email: body.user.emailAddress ?? 'unknown account' }
}

export interface RemoteBackup {
  fileId: string
  /** stamped in appProperties at upload time; lets a device compare freshness without downloading */
  exportedAtMs: number | null
  sizeBytes: number
}

/** Newest backup file if several exist (two devices creating it at once). */
export async function findBackupFile(token: string): Promise<RemoteBackup | null> {
  const q = encodeURIComponent(`name = '${FILE_NAME}' and trashed = false`)
  const fields = encodeURIComponent('files(id,size,appProperties)')
  const url = `${FILES_URL}?spaces=appDataFolder&q=${q}&orderBy=${encodeURIComponent('modifiedTime desc')}&fields=${fields}`
  const body = (await (await driveFetch(token, url)).json()) as {
    files?: { id: string; size?: string; appProperties?: Record<string, string> }[]
  }
  const f = body.files?.[0]
  if (!f) return null
  const t = Number(f.appProperties?.exportedAtMs)
  return { fileId: f.id, exportedAtMs: Number.isFinite(t) && t > 0 ? t : null, sizeBytes: Number(f.size ?? 0) }
}

/** Create (fileId=null) or overwrite the backup — metadata + content in one atomic multipart request. */
export async function uploadBackup(token: string, fileId: string | null, data: ExportData): Promise<string> {
  const boundary = `benchpress-${crypto.randomUUID()}`
  const metadata = {
    appProperties: { exportedAtMs: String(data.exportedAtMs) },
    ...(fileId ? {} : { name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' }),
  }
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}` +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}` +
    `\r\n--${boundary}--`
  const res = await driveFetch(token, `${UPLOAD_URL}${fileId ? `/${encodeURIComponent(fileId)}` : ''}?uploadType=multipart`, {
    method: fileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  return ((await res.json()) as { id: string }).id
}

export async function downloadBackup(token: string, fileId: string): Promise<unknown> {
  return (await driveFetch(token, `${FILES_URL}/${encodeURIComponent(fileId)}?alt=media`)).json()
}
