import { todayDate } from '../domain/dates'
import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import {
  exportData,
  getLastExportAt,
  importData,
  markExported,
  MAX_BACKUP_BYTES,
  resetWorkouts,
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
import { IssueReport } from './components/IssueReport'
import type { ThemePreference } from './theme'
import { UNIT_LABEL } from '../domain/weight'
import { setWeightUnit, useWeightUnit } from './weightUnit'

const themes = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const

function downloadJson(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function SettingsScreen({ theme, onThemeChange }: {
  theme: ThemePreference
  onThemeChange: (theme: ThemePreference) => void
}) {
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [usage, setUsage] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [showRevokeHint, setShowRevokeHint] = useState(false)
  // connect found an existing Drive backup: the three choices are shown together in the Drive card
  const [driveChoice, setDriveChoice] = useState<RemoteBackup | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const weekCount = useLiveQuery(() => db.weeks.count(), [])
  const lastExport = useLiveQuery(() => getLastExportAt(), [])
  const drive = useLiveQuery(() => getDriveState(), [])
  const unit = useWeightUnit()

  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted)
    void navigator.storage?.estimate?.().then((e) => {
      if (e.usage != null) setUsage(`${(e.usage / 1024).toFixed(0)} KB used`)
    })
  }, [])

  const requestPersist = async () => {
    const ok = (await navigator.storage?.persist?.()) ?? false
    setPersisted(ok)
    setStatus(ok ? 'Browser storage is now protected.' : 'The browser declined the request. Keep downloading backups.')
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

  const runDriveRestore = async (known?: RemoteBackup) => {
    setStatus('Restoring from Drive…')
    const r = await fetchRemoteBackup(known)
    if (!r) {
      setStatus('No backup found in Drive.')
      return
    }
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
      setDriveChoice(remote)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'connect failed')
    }
  }

  const resolveDriveChoice = async (choice: 'restore' | 'replace' | 'cancel') => {
    const remote = driveChoice
    setDriveChoice(null)
    if (!remote) return
    try {
      if (choice === 'restore') await runDriveRestore(remote)
      else if (choice === 'replace') {
        await backupNow(true)
        setStatus("Connected. Drive backup replaced with this device's data.")
      } else {
        await disconnectDrive()
        setStatus('Not connected. Nothing was changed.')
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'connect failed')
    }
  }

  const doDriveRestore = async () => {
    if (!window.confirm('Replace all workouts on this device with the Google Drive backup?')) return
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
    setStatus(
      st.lastError ?? (st.conflict ? 'Drive backup not replaced. Check your connection and try again.' : "Drive backup replaced with this device's data."),
    )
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
    if (!window.confirm('Reset all workouts? Your local plan and workout history will be erased.')) return
    await resetWorkouts(todayDate())
    setStatus('Your workout list is now empty.')
  }

  // ponytail: a fixed 7-day staleness threshold; make it configurable if it ever nags
  const exportStale = lastExport == null || lastExport <= 0 || Date.now() - lastExport > 7 * 864e5

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Settings</h1>
      </header>

      <div className="settings-status" role="status" aria-live="polite">
        {status && <p className="banner">{status}</p>}
      </div>

      <section className="settings-group">
        <h2 id="theme-heading">Theme</h2>
        <div className="btn-row theme-options" role="radiogroup" aria-labelledby="theme-heading">
          {themes.map(({ value, label }) => (
            <label key={value}>
              <input
                className="sr-only"
                type="radio"
                name="theme"
                value={value}
                checked={theme === value}
                onChange={() => onThemeChange(value)}
              />
              <span className="btn">{label}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h2 id="unit-heading">Weight unit</h2>
        <div className="btn-row theme-options" role="radiogroup" aria-labelledby="unit-heading">
          {(['kg', 'lb'] as const).map((value) => (
            <label key={value}>
              <input
                className="sr-only"
                type="radio"
                name="weight-unit"
                value={value}
                checked={unit === value}
                onChange={() => setWeightUnit(value)}
              />
              <span className="btn">{UNIT_LABEL[value]}</span>
            </label>
          ))}
        </div>
        <p className="settings-note">All weights are shown in this unit, whichever unit they were entered in.</p>
      </section>

      <section className="settings-group">
        <h2>Backup file</h2>
        <p className="settings-note">Keep a copy outside this browser.</p>
        <p className={lastExport != null && lastExport > 0 ? 'settings-note' : 'settings-note nudge'}>
          {lastExport != null && lastExport > 0 ? `Last download: ${isoLocalDate(new Date(lastExport))}` : 'No backup downloaded yet.'}
        </p>
        <div className="btn-row">
          <button type="button" className={exportStale ? 'btn primary' : 'btn'} onClick={() => void doExport()}>
            Download backup
          </button>
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            Restore file…
          </button>
        </div>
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
        <h2>Google Drive backup</h2>
        {driveChoice ? (
          <>
            <p className="settings-note nudge">
              Found a Drive backup from{' '}
              {driveChoice.exportedAtMs ? isoLocalDate(new Date(driveChoice.exportedAtMs)) : 'an unknown date'}. Which copy
              should win?
            </p>
            <button type="button" className="btn" onClick={() => void resolveDriveChoice('restore')}>
              Restore Drive backup here
            </button>
            <p className="btn-caption">Replaces the workouts on this device.</p>
            <button type="button" className="btn" onClick={() => void resolveDriveChoice('replace')}>
              Replace Drive backup with this device
            </button>
            <p className="btn-caption">Overwrites the copy in Drive.</p>
            <button type="button" className="btn" onClick={() => void resolveDriveChoice('cancel')}>
              Cancel connection
            </button>
          </>
        ) : drive?.connected ? (
          <>
            <p className="settings-note">
              Changes are backed up automatically to Google Drive.{' '}
              {drive.lastBackupAtMs > 0
                ? `Last backup: ${new Date(drive.lastBackupAtMs).toLocaleString()}`
                : 'First backup pending.'}
              {drive.accountEmail && ` Account: ${drive.accountEmail}`}
            </p>
            {drive.conflict ? (
              <>
                <p className="settings-note alert">
                  Backup is paused because another device updated the Drive backup. Restore it here or overwrite it with
                  this device's data.
                </p>
                {drive.lastError && <p className="settings-note alert">Last attempt failed: {drive.lastError}</p>}
                {drive.needsSignIn && (
                  <button type="button" className="btn primary" onClick={() => void doReconnect()}>
                    Reconnect
                  </button>
                )}
                <button type="button" className="btn" onClick={() => void doOverwriteDrive()}>
                  Overwrite Drive backup
                </button>
              </>
            ) : drive.needsSignIn || !hasSession() ? (
              <>
                <p className="settings-note alert">
                  {drive.needsSignIn
                    ? 'Sign in to Google to resume backups.'
                    : 'Reconnect once so backups keep working in the background without asking you to sign in.'}
                </p>
                <button type="button" className="btn primary" onClick={() => void doReconnect()}>
                  Reconnect
                </button>
              </>
            ) : (
              drive.lastError && <p className="settings-note alert">Last attempt failed: {drive.lastError}</p>
            )}
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => void doDriveRestore()}>
                Restore from Drive…
              </button>
              <button type="button" className="btn" onClick={() => void doDisconnect()}>
                Disconnect
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="settings-note">Back up automatically and restore on another device.</p>
            <button type="button" className={exportStale ? 'btn' : 'btn primary'} onClick={() => void doConnect()}>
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
        <div className="settings-heading">
          <h2>Storage</h2>
          <span className={`storage-status${persisted == null ? '' : persisted ? ' protected' : ' unprotected'}`}>
            {persisted == null ? 'Checking…' : persisted ? 'Protected' : 'Not protected'}
          </span>
        </div>
        <p className="settings-note">
          {weekCount ?? '…'} weeks stored{usage ? ` · ${usage}` : ''}
        </p>
        {persisted === false && (
          <>
            <p className="settings-note">The browser may clear this data.</p>
            <button type="button" className="btn" onClick={() => void requestPersist()}>
              Ask browser to keep data
            </button>
          </>
        )}
      </section>

      <IssueReport />

      <section className="settings-group danger-group">
        <h2>Danger zone</h2>
        <p className="settings-note">Erases your local plan and workout history.</p>
        <button type="button" className="btn danger" onClick={() => void doReset()}>
          Reset all data
        </button>
      </section>

      <p className="version-line">Benchpress v2.0.0 · local-first · offline</p>
    </div>
  )
}
