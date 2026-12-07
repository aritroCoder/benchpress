// Google Drive appDataFolder transport: GIS token auth + the four Drive REST
// calls we need, via plain fetch. No gapi client library.

import type { ExportData } from '../db/repo'

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const FILE_NAME = 'benchpress-backup.json'
const FILES_URL = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'

interface TokenResponse {
  access_token?: string
  expires_in?: number | string
  error?: string
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(cfg: {
            client_id: string
            scope: string
            callback: (r: TokenResponse) => void
            error_callback?: (e: { type: string }) => void
          }): { requestAccessToken(cfg?: { prompt?: string }): void }
          revoke(token: string, done?: () => void): void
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

export const isNotFound = (e: unknown): boolean => e instanceof DriveError && e.status === 404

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

/**
 * GIS token model: ~1h access tokens, no refresh tokens in the browser. Renewal
 * rides the Google session cookie; without a user gesture the consent popup gets
 * blocked, so silent (interactive=false) attempts must fail fast instead of hanging.
 */
export async function getToken(interactive: boolean): Promise<string> {
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token
  await loadGsi()
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID
  if (!clientId) throw new Error('VITE_GOOGLE_CLIENT_ID is not set')
  return new Promise<string>((resolve, reject) => {
    if (!interactive) setTimeout(() => reject(new AuthError('silent sign-in timed out')), 15_000)
    window
      .google!.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: (r) => {
          if (r.access_token) {
            cached = { token: r.access_token, expiresAt: Date.now() + Number(r.expires_in ?? 3600) * 1000 }
            resolve(r.access_token)
          } else {
            reject(new AuthError(r.error ?? 'sign-in failed'))
          }
        },
        error_callback: (e) => reject(new AuthError(e.type)),
      })
      .requestAccessToken({ prompt: '' })
  })
}

export function revokeToken(): void {
  if (cached) window.google?.accounts.oauth2.revoke(cached.token)
  cached = null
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

export interface RemoteBackup {
  fileId: string
  /** stamped in appProperties at upload time; lets a device compare freshness without downloading */
  exportedAtMs: number | null
}

export async function findBackupFile(token: string): Promise<RemoteBackup | null> {
  const q = encodeURIComponent(`name = '${FILE_NAME}' and trashed = false`)
  const url = `${FILES_URL}?spaces=appDataFolder&q=${q}&fields=${encodeURIComponent('files(id,appProperties)')}`
  const body = (await (await driveFetch(token, url)).json()) as {
    files?: { id: string; appProperties?: Record<string, string> }[]
  }
  const f = body.files?.[0]
  if (!f) return null
  const t = Number(f.appProperties?.exportedAtMs)
  return { fileId: f.id, exportedAtMs: Number.isFinite(t) && t > 0 ? t : null }
}

/** Create (fileId=null) or overwrite the backup — metadata + content in one atomic multipart request. */
export async function uploadBackup(token: string, fileId: string | null, data: ExportData): Promise<string> {
  const boundary = 'benchpress-backup-boundary'
  const metadata = {
    appProperties: { exportedAtMs: String(data.exportedAtMs) },
    ...(fileId ? {} : { name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' }),
  }
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}` +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}` +
    `\r\n--${boundary}--`
  const res = await driveFetch(token, `${UPLOAD_URL}${fileId ? `/${fileId}` : ''}?uploadType=multipart`, {
    method: fileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  return ((await res.json()) as { id: string }).id
}

export async function downloadBackup(token: string, fileId: string): Promise<unknown> {
  return (await driveFetch(token, `${FILES_URL}/${fileId}?alt=media`)).json()
}
