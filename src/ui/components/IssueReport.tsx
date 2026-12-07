import { useRef, useState, type FormEvent } from 'react'
import limits from '../reportLimits.json'

const issuesUrl = 'https://github.com/aritroCoder/benchpress/issues'
const maxBytes = limits.totalMiB * 1024 ** 2

type Upload = { url: string; fields: Record<string, string> }
type Draft = { id: string; uploads: Upload[]; expiresAt: number; uploaded: number }

class ReportError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function reportRequest<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  })
  const result = await response.json()
  if (!response.ok) throw new ReportError(result.error || 'Could not submit the report.', response.status)
  return result
}

export function IssueReport() {
  const authUrl = import.meta.env.VITE_AUTH_URL?.trim()
  const reportUrl = authUrl ? `${authUrl.replace(/\/$/, '')}/reports` : null
  const dialog = useRef<HTMLDialogElement>(null)
  const draft = useRef<Draft | null>(null)
  const busy = useRef(false)
  const [description, setDescription] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [issue, setIssue] = useState<number | null>(null)

  function changeFiles(next: File[]) {
    if (next.length > limits.fileCount) {
      setError(`Attach up to ${limits.fileCount} files.`)
    } else if (next.some((file) => !file.size || file.name.length > 255)) {
      setError('Choose files with content and names up to 255 characters.')
    } else if (next.reduce((total, file) => total + file.size, 0) > maxBytes) {
      setError(`Attachments must total ${limits.totalMiB} MB or less.`)
    } else {
      draft.current = null
      setFiles(next)
      setError('')
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const details = description.trim()
    if (busy.current || !reportUrl || !details) return
    busy.current = true
    setError('')
    setProgress('Preparing report…')
    try {
      let current = draft.current
      if (!current || (current.uploaded < files.length && Date.now() >= current.expiresAt)) {
        const prepared = await reportRequest<Omit<Draft, 'uploaded'>>(reportUrl, {
          action: 'prepare',
          description: details,
          files: files.map(({ name, size }) => ({ name, size })),
        })
        current = { ...prepared, uploaded: 0 }
        draft.current = current
      }
      for (let index = current.uploaded; index < files.length; index++) {
        setProgress(`Uploading ${index + 1} of ${files.length}…`)
        const upload = current.uploads[index]
        const data = new FormData()
        for (const [name, value] of Object.entries(upload.fields)) data.append(name, value)
        data.append('file', files[index]) // S3 requires the file to be the last field.
        const response = await fetch(upload.url, { method: 'POST', body: data, signal: AbortSignal.timeout(300_000) })
        if (!response.ok) throw new ReportError(`Could not upload ${files[index].name}. Try again.`, response.status)
        current.uploaded++
      }
      setProgress('Creating GitHub issue…')
      const { number } = await reportRequest<{ number: number }>(reportUrl, { action: 'submit', id: current.id })
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Invalid issue number')
      draft.current = null
      setIssue(number)
      setDescription('')
      setFiles([])
    } catch (e) {
      if (e instanceof ReportError) {
        if (e.status === 410) draft.current = null
        if (e.status === 422 && draft.current) draft.current.uploaded = 0
        setError(e.message)
      } else {
        setError('Could not submit the report. Check your connection and try again.')
      }
    } finally {
      busy.current = false
      setProgress('')
    }
  }

  const posting = Boolean(progress)
  return (
    <section className="settings-group">
      <h2>Support</h2>
      <button type="button" className="btn" onClick={() => dialog.current?.showModal()}>
        Report an issue
      </button>
      <dialog
        ref={dialog}
        className="issue-dialog"
        aria-labelledby="issue-heading"
        onCancel={(event) => { if (busy.current) event.preventDefault() }}
        onClose={() => setIssue(null)}
      >
        <h2 id="issue-heading">Report an issue</h2>
        {issue ? (
          <>
            <p className="settings-note" role="status">GitHub issue #{issue} was created.</p>
            <a className="btn primary" href={`${issuesUrl}/${issue}`} target="_blank" rel="noreferrer">View on GitHub</a>
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>Done</button>
          </>
        ) : reportUrl ? (
          <form onSubmit={(event) => void submit(event)}>
            <p className="settings-note">Your description and attachments will be public on GitHub.</p>
            <label htmlFor="issue-description">Description</label>
            <textarea
              id="issue-description"
              rows={5}
              maxLength={limits.descriptionLength}
              required
              disabled={posting}
              value={description}
              onChange={(event) => {
                draft.current = null
                setDescription(event.target.value)
                setError('')
              }}
            />
            <label htmlFor="issue-files">Attachments</label>
            <input
              id="issue-files"
              type="file"
              multiple
              disabled={posting}
              aria-describedby="issue-file-limits"
              onChange={(event) => {
                changeFiles([...files, ...Array.from(event.target.files ?? [])])
                event.target.value = ''
              }}
            />
            <p id="issue-file-limits" className="settings-note">Up to {limits.fileCount} files, {limits.totalMiB} MB total.</p>
            {files.length > 0 && (
              <ul className="issue-files">
                {files.map((file, index) => (
                  <li key={`${index}-${file.name}`}>
                    <span>{file.name}</span>
                    <button
                      type="button"
                      disabled={posting}
                      aria-label={`Remove ${file.name}`}
                      onClick={() => changeFiles(files.filter((_, i) => i !== index))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {error && <p className="settings-note alert" role="alert">{error}</p>}
            <div className="btn-row">
              <button type="button" className="btn" disabled={posting} onClick={() => dialog.current?.close()}>Cancel</button>
              <button type="submit" className="btn primary" disabled={posting || !description.trim()}>Submit report</button>
            </div>
            {progress && <p className="settings-note issue-progress" role="status">{progress}</p>}
          </form>
        ) : (
          <>
            <p className="settings-note">Report an issue directly on GitHub.</p>
            <a className="btn primary" href={`${issuesUrl}/new`} target="_blank" rel="noreferrer">Open GitHub</a>
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>Done</button>
          </>
        )}
      </dialog>
    </section>
  )
}
