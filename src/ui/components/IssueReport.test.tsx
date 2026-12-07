// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { IssueReport } from './IssueReport'

it('keeps the description and attachments when an upload fails, then links to the created issue', async () => {
  vi.stubEnv('VITE_AUTH_URL', 'https://benchpress.example/')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const uploadUrl = 'https://uploads.example/'
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ id: 'draft', uploads: [{ url: uploadUrl, fields: { key: 'file' } }] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ number: 42 }))
  vi.stubGlobal('fetch', fetch)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  try {
    act(() => root.render(<IssueReport />))
    const dialog = container.querySelector('dialog')!
    dialog.showModal = () => { dialog.open = true }
    act(() => container.querySelector('button')!.click())
    expect(dialog.open).toBe(true)

    const description = dialog.querySelector('textarea')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(description, 'The timer freezes.')
      description.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const attachment = new File(['video'], 'timer.mp4', { type: 'video/mp4' })
    const picker = dialog.querySelector<HTMLInputElement>('input[type=file]')!
    act(() => {
      Object.defineProperty(picker, 'files', { value: [attachment] })
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const submit = () => act(async () => { dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.click() })
    await submit()
    expect(dialog.querySelector('[role=alert]')?.textContent).toContain('Could not upload timer.mp4')
    expect(description.value).toBe('The timer freezes.')
    expect(dialog.querySelector('li')?.textContent).toContain('timer.mp4')

    await submit()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://benchpress.example/reports', uploadUrl, uploadUrl, 'https://benchpress.example/reports',
    ])
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      action: 'prepare', description: 'The timer freezes.', files: [{ name: 'timer.mp4', size: 5 }],
    })
    expect(fetch.mock.calls[2][1].body.get('file')).toBe(attachment)
    expect(dialog.querySelector('a')?.href).toBe('https://github.com/aritroCoder/benchpress/issues/42')
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
