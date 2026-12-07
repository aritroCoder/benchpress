import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import {
  exportData,
  getLastExportAt,
  importData,
  markExported,
  MAX_BACKUP_BYTES,
  resetToSeed,
  validateImport,
} from '../db/repo'
import { isoLocalDate } from '../domain/dates'
import {
  applyDriveRestore,
  backupNow,
  connectDrive,
  disconnectDrive,
  fetchRemoteBackup,
  getDriveState,
  reconnectDrive,
} from '../backup/autoBackup'
import { hasSession, type RemoteBackup } from '../backup/drive'

function downloadJson(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function SettingsScreen() {
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [usage, setUsage] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [showRevokeHint, setShowRevokeHint] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const weekCount = useLiveQuery(() => db.weeks.count(), [])
  const lastExport = useLiveQuery(() => getLastExportAt(), [])
  const drive = useLiveQuery(() => getDriveState(), [])

  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted)
    void navigator.storage?.estimate?.().then((e) => {
      if (e.usage != null) setUsage(`${(e.usage / 1024).toFixed(0)} KB used`)
    })
  }, [])

  const requestPersist = async () => {
    const ok = await navigator.storage?.persist?.()
    setPersisted(ok ?? false)
  }

  const doExport = async () => {
    const data = await exportData()
    downloadJson(data, `benchpress-export-${isoLocalDate(new Date())}.json`)
    await markExported()
    setStatus('Exported.')
  }

  const doImport = async (file: File) => {
    setStatus('')
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('invalid backup: file too large')
      const parsed: unknown = JSON.parse(await file.text())
      const weeks = validateImport(parsed)
      if (!window.confirm(`Replace ALL current data with ${weeks.length} weeks from this backup?`)) return
      // safety net: auto-export current data before replacing
      downloadJson(await exportData(), `benchpress-pre-import-backup-${isoLocalDate(new Date())}.json`)
      await importData(weeks)
      setStatus(`Imported ${weeks.length} weeks.`)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'import failed')
    }
  }

  /** Fetch + apply the Drive backup; `known` = the file the connect flow already confirmed (skips the confirm). */
  const runDriveRestore = async (known?: RemoteBackup) => {
    const preConfirmed = known != null
    const r = await fetchRemoteBackup(known)
    if (!r) {
      setStatus('No backup found in Drive.')
      return
    }
    const when = r.exportedAtMs ? ` (${isoLocalDate(new Date(r.exportedAtMs))})` : ''
    if (!preConfirmed && !window.confirm(`Replace ALL current data with ${r.weeks.length} weeks from the Drive backup${when}?`))
      return
    // same safety net as file import: local download of current data before replacing
    downloadJson(await exportData(), `benchpress-pre-restore-backup-${isoLocalDate(new Date())}.json`)
    await applyDriveRestore(r)
    setStatus(`Restored ${r.weeks.length} weeks from Drive.`)
  }

  const doConnect = async () => {
    setStatus('')
    try {
      const remote = await connectDrive()
      if (!remote) {
        await backupNow()
        setStatus('Connected. First backup uploaded.')
        return
      }
      const when = remote.exportedAtMs ? isoLocalDate(new Date(remote.exportedAtMs)) : 'an unknown date'
      if (
        window.confirm(
          `Found a Drive backup from ${when}.\n\nOK — restore it onto this device (replaces current data).\nCancel — keep this device's data (the Drive backup will be overwritten).`,
        )
      ) {
        await runDriveRestore(remote)
      } else {
        await backupNow(true)
        setStatus("Connected. Drive backup replaced with this device's data.")
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'connect failed')
    }
  }

  const doDriveRestore = async () => {
    setStatus('')
    try {
      await runDriveRestore()
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'restore failed')
    }
  }

  const doOverwriteDrive = async () => {
    if (!window.confirm("Overwrite the Drive backup with this device's data? The other device's changes will be lost.")) return
    setStatus('')
    await backupNow(true)
    const st = await getDriveState()
    setStatus(st.lastError ?? "Drive backup replaced with this device's data.")
  }

  const doReconnect = async () => {
    setStatus('')
    try {
      await reconnectDrive()
      setStatus('Reconnected.')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'sign-in failed')
    }
  }

  const doDisconnect = async () => {
    if (!window.confirm('Stop backing up to Google Drive? The existing backup stays in your Drive.')) return
    const revoked = await disconnectDrive()
    setStatus(revoked ? 'Cloud backup off. Google access revoked.' : 'Cloud backup off.')
    setShowRevokeHint(!revoked)
  }

  const doReset = async () => {
    if (!window.confirm('Reset to the original Mesocycle 9 seed? ALL logged data will be lost.')) return
    await resetToSeed()
    setStatus('Reset to seed.')
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Settings</h1>
      </header>

      <section className="settings-group">
        <h2>Backup</h2>
        <p className="settings-note">
          Your data lives only in this browser. The export file is the real backup — take one regularly.
          {lastExport != null && lastExport > 0 ? ` Last export: ${isoLocalDate(new Date(lastExport))}` : ' Never exported yet.'}
        </p>
        <button type="button" className="btn primary" onClick={() => void doExport()}>
          Export JSON
        </button>
        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
          Import backup…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void doImport(f)
            e.target.value = ''
          }}
        />
      </section>

      <section className="settings-group">
        <h2>Cloud backup</h2>
        {drive?.connected ? (
          <>
            <p className="settings-note">
              Auto backup to Google Drive is on — changes upload automatically.{' '}
              {drive.lastBackupAtMs > 0
                ? `Last backup: ${new Date(drive.lastBackupAtMs).toLocaleString()}`
                : 'First backup pending.'}
              {drive.accountEmail && ` Account: ${drive.accountEmail}`}
            </p>
            {drive.conflict ? (
              <>
                <p className="settings-note alert">
                  Backup is paused — another device updated the Drive backup. Restore it here, or overwrite it with this
                  device's data.
                </p>
                <button type="button" className="btn" onClick={() => void doOverwriteDrive()}>
                  Overwrite Drive backup
                </button>
              </>
            ) : drive.needsSignIn || !hasSession() ? (
              <>
                <p className="settings-note alert">
                  {drive.needsSignIn
                    ? 'Backup is paused — Google sign-in needed.'
                    : 'Reconnect once so backups keep working in the background without asking you to sign in.'}
                </p>
                <button type="button" className="btn primary" onClick={() => void doReconnect()}>
                  Reconnect
                </button>
              </>
            ) : (
              drive.lastError && <p className="settings-note alert">Last attempt failed: {drive.lastError}</p>
            )}
            <button type="button" className="btn" onClick={() => void doDriveRestore()}>
              Restore from Drive…
            </button>
            <button type="button" className="btn" onClick={() => void doDisconnect()}>
              Disconnect
            </button>
          </>
        ) : (
          <>
            <p className="settings-note">
              Back up automatically to your Google Drive (hidden app folder). Sign in once — on a new device, sign in
              with the same account to restore everything.
            </p>
            <button type="button" className="btn primary" onClick={() => void doConnect()}>
              Connect Google Drive
            </button>
            {showRevokeHint && (
              <p className="settings-note">
                Google didn't confirm access was removed. To revoke it fully, remove Benchpress in your{' '}
                <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">
                  Google Account connections
                </a>
                .
              </p>
            )}
          </>
        )}
      </section>

      <section className="settings-group">
        <h2>Storage</h2>
        <p className="settings-note">
          {weekCount ?? '…'} weeks stored. {usage}
          <br />
          Persistent storage: {persisted == null ? 'unknown' : persisted ? 'granted' : 'not granted'} — this is a
          request, not a guarantee. Install to home screen and keep exports.
        </p>
        {persisted === false && (
          <button type="button" className="btn" onClick={() => void requestPersist()}>
            Request persistent storage
          </button>
        )}
      </section>

      <section className="settings-group">
        <h2>Danger zone</h2>
        <button type="button" className="btn danger" onClick={() => void doReset()}>
          Reset to seed
        </button>
      </section>

      {status && <p className="status-line">{status}</p>}
      <p className="version-line">Benchpress v2.0.0 · local-first · offline</p>
    </div>
  )
}
