// Google OAuth token broker for the Drive backup (AWS Lambda behind a Function URL).
// Uses the client secret so the PWA can get long-lived Drive access without a
// sign-in popup every hour. Stateless: a user's "session" is their Google refresh
// token sealed with AES-256-GCM under a key only this function has, stored on
// their own device. No database, so any number of Google accounts cost nothing extra.
//
// POST JSON, one of:
//   { action: 'exchange', code }  → { accessToken, expiresIn, session }
//   { action: 'refresh', session } → { accessToken, expiresIn }   401 = sign in again
//   { action: 'revoke', session }  → { revoked }

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const AAD = Buffer.from('benchpress-session-v1')
const MAX_BODY = 4096

const { GOOGLE_CLIENT_ID, SESSION_KEY, CLIENT_SECRET_PARAM, ALLOWED_ORIGINS = '' } = process.env
const key = Buffer.from(SESSION_KEY ?? '', 'base64')
const origins = new Set(ALLOWED_ORIGINS.split(',').filter(Boolean))

// The client secret lives in SSM Parameter Store (SecureString), entered by the owner in the
// AWS console, so it never passes through deploy scripts or env vars. Cached per container.
let clientSecret = process.env.GOOGLE_CLIENT_SECRET // tests only
async function getClientSecret() {
  if (clientSecret || !CLIENT_SECRET_PARAM) return clientSecret
  try {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm') // bundled in the Lambda runtime
    const out = await new SSMClient({}).send(new GetParameterCommand({ Name: CLIENT_SECRET_PARAM, WithDecryption: true }))
    clientSecret = out.Parameter?.Value?.trim() || undefined
  } catch (e) {
    console.error('client secret unavailable', e instanceof Error ? e.name : typeof e)
  }
  return clientSecret
}

class HttpError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

export function seal(refreshToken, k = key) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', k, iv).setAAD(AAD)
  const ct = Buffer.concat([c.update(refreshToken, 'utf8'), c.final()])
  return `v1.${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`
}

export function open(session, k = key) {
  if (typeof session !== 'string' || !session.startsWith('v1.') || session.length > 2048) throw new HttpError(401, 'reauth')
  const raw = Buffer.from(session.slice(3), 'base64url')
  if (raw.length < 29) throw new HttpError(401, 'reauth')
  try {
    const d = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12)).setAAD(AAD)
    d.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')
  } catch {
    throw new HttpError(401, 'reauth') // tampered, or sealed under a rotated key
  }
}

async function google(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, client_secret: await getClientSecret(), ...params }),
  })
  const body = await res.json().catch(() => ({}))
  if (res.ok) {
    if (!String(body.scope ?? '').split(' ').includes(SCOPE)) throw new HttpError(403, 'scope_denied')
    return body
  }
  // revoked access, password change, 6 months unused, or a reused/forged code
  if (body.error === 'invalid_grant') throw new HttpError(401, 'reauth')
  throw new HttpError(502, 'google_error')
}

async function handle(req) {
  switch (req.action) {
    case 'exchange': {
      if (typeof req.code !== 'string' || req.code.length > 1024) throw new HttpError(400, 'bad_request')
      // 'postmessage' = the redirect URI GIS's popup code flow uses
      const t = await google({ grant_type: 'authorization_code', code: req.code, redirect_uri: 'postmessage' })
      // no refresh token = this account already granted offline access elsewhere; the client
      // still gets an hour of access and asks again next time
      const session = t.refresh_token ? seal(t.refresh_token) : undefined
      return { accessToken: t.access_token, expiresIn: t.expires_in, session }
    }
    case 'refresh': {
      const t = await google({ grant_type: 'refresh_token', refresh_token: open(req.session) })
      return { accessToken: t.access_token, expiresIn: t.expires_in }
    }
    case 'revoke': {
      const res = await fetch(`${REVOKE_URL}?token=${encodeURIComponent(open(req.session))}`, { method: 'POST' })
      return { revoked: res.ok }
    }
    default:
      throw new HttpError(400, 'bad_request')
  }
}

const reply = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
})

// CORS headers/preflight come from the Function URL config; adding them here would duplicate them.
export async function handler(event) {
  if (event.rawPath === '/reports' || event.rawPath?.startsWith('/reports/')) {
    const { handler: report } = await import('./reports.mjs')
    return report(event)
  }
  if (key.length !== 32 || !GOOGLE_CLIENT_ID) return reply(500, { error: 'misconfigured' })
  if (event.requestContext?.http?.method !== 'POST') return reply(405, { error: 'method_not_allowed' })
  // browsers always send Origin on cross-origin POSTs; keeps other sites from using the broker
  if (!origins.has(event.headers?.origin ?? '')) return reply(403, { error: 'forbidden_origin' })
  if (!(await getClientSecret())) return reply(503, { error: 'client_secret_missing' })
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '')
  if (raw.length > MAX_BODY) return reply(413, { error: 'too_large' })
  try {
    let req
    try {
      req = JSON.parse(raw)
    } catch {
      throw new HttpError(400, 'bad_request')
    }
    return reply(200, await handle(req ?? {}))
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message })
    console.error('unexpected', e instanceof Error ? e.name : typeof e) // never log tokens
    return reply(500, { error: 'internal' })
  }
}
