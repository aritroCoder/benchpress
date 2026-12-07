import { beforeEach, describe, expect, it, vi } from 'vitest'

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
type Cfg = { include_granted_scopes?: boolean; callback: (r: Record<string, unknown>) => void }

let lastCfg: Cfg
const requestCode = vi.fn()
let store: Map<string, string>
/** broker replies by action; a number = that HTTP status with no body */
let replies: Record<string, unknown>
const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
  const r = replies[(JSON.parse(init.body) as { action: string }).action]
  if (typeof r === 'number') return new Response('{}', { status: r })
  return new Response(JSON.stringify(r), { status: 200 })
})

async function load() {
  vi.resetModules() // fresh token cache per test
  return import('./drive')
}

const brokerCalls = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body) as Record<string, string>)

beforeEach(() => {
  vi.clearAllMocks()
  store = new Map()
  replies = {
    exchange: { accessToken: 'tok', expiresIn: 3600, session: 'v1.sealed' },
    refresh: { accessToken: 'fresh', expiresIn: 3600 },
    revoke: { revoked: true },
  }
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client')
  vi.stubEnv('VITE_AUTH_URL', 'https://broker.test/')
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  vi.stubGlobal('window', {
    google: {
      accounts: {
        oauth2: {
          initCodeClient: (cfg: Cfg) => {
            lastCfg = cfg
            return { requestCode }
          },
        },
      },
    },
  })
})

async function signIn(d: Awaited<ReturnType<typeof load>>, response: Record<string, unknown> = { code: 'c', scope: SCOPE }) {
  const p = d.getToken(true)
  await vi.waitFor(() => expect(requestCode).toHaveBeenCalled())
  lastCfg.callback(response)
  return p
}

describe('Drive sign-in via the token broker', () => {
  it('never connected: background callers get no popup, just an AuthError', async () => {
    const d = await load()
    await expect(d.getToken(false)).rejects.toBeInstanceOf(d.AuthError)
    expect(requestCode).not.toHaveBeenCalled()
  })

  it('exchanges the code, asks for exactly the Drive scope, stores the session', async () => {
    const d = await load()
    expect(await signIn(d)).toBe('tok')
    expect(lastCfg.include_granted_scopes).toBe(false)
    expect(brokerCalls()).toEqual([{ action: 'exchange', code: 'c' }])
    expect(store.get('benchpress.driveSession')).toBe('v1.sealed')
  })

  it('after a relaunch, background callers renew silently from the session', async () => {
    store.set('benchpress.driveSession', 'v1.sealed')
    const d = await load()
    const [a, b] = await Promise.all([d.getToken(false), d.getToken(false)])
    expect([a, b]).toEqual(['fresh', 'fresh'])
    expect(brokerCalls()).toEqual([{ action: 'refresh', session: 'v1.sealed' }]) // deduped
    expect(requestCode).not.toHaveBeenCalled()
  })

  it('a dead session is dropped: AuthError in the background, popup when interactive', async () => {
    store.set('benchpress.driveSession', 'v1.revoked')
    replies.refresh = 401
    const d = await load()
    await expect(d.getToken(false)).rejects.toBeInstanceOf(d.AuthError)
    expect(store.has('benchpress.driveSession')).toBe(false)
    expect(await signIn(d)).toBe('tok')
  })

  it('a broker outage is not a sign-out', async () => {
    store.set('benchpress.driveSession', 'v1.sealed')
    replies.refresh = 502
    const d = await load()
    const e = await d.getToken(false).catch((x: unknown) => x)
    expect(e).not.toBeInstanceOf(d.AuthError)
    expect(store.get('benchpress.driveSession')).toBe('v1.sealed')
  })

  it('rejects a grant where the user unticked Drive access', async () => {
    const d = await load()
    await expect(signIn(d, { code: 'c', scope: 'openid' })).rejects.toThrow(/not granted/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a sign-in finishing after disconnect is discarded', async () => {
    const d = await load()
    const p = d.getToken(true)
    await vi.waitFor(() => expect(requestCode).toHaveBeenCalled())
    expect(await d.revokeToken()).toBe(false) // nothing stored yet to revoke
    lastCfg.callback({ code: 'late', scope: SCOPE })
    await expect(p).rejects.toThrow(/disconnected/)
    expect(store.has('benchpress.driveSession')).toBe(false)
  })

  it("revokeToken revokes the session through the broker and reports Google's answer", async () => {
    const d = await load()
    await signIn(d)
    expect(await d.revokeToken()).toBe(true)
    expect(brokerCalls().at(-1)).toEqual({ action: 'revoke', session: 'v1.sealed' })
    expect(store.has('benchpress.driveSession')).toBe(false)
    await expect(d.getToken(false)).rejects.toBeInstanceOf(d.AuthError)
  })
})
