# Benchpress

<p>
  <img src="assets/img1.jpg" alt="Today screen" width="24%" />
  <img src="assets/img2.jpg" alt="Plan screen" width="24%" />
  <img src="assets/img3.jpg" alt="History screen" width="24%" />
  <img src="assets/img4.jpg" alt="Settings screen" width="24%" />
</p>

A personal workout tracker, built to match one training system — not a general-purpose gym app.

Local-first PWA: all data lives in IndexedDB on the device, works fully offline, no server, no account. It mirrors the mesocycle → week → day → exercise structure of a Google Sheet, marks exercises for progression, and rolls the plan forward every week automatically.

## Quick start

```bash
npm install
npm run dev            # http://localhost:5199
```

Use it on your phone (same Wi-Fi): `npm run dev` prints a Network URL — open that, then **Add to Home Screen** to install it as an offline app. Installing is what makes storage persistent, so do it before logging real workouts.

> Shell note (this machine): npm installs need
> `env -u npm_config_allow_scripts -u npm_config_local_prefix npm install`.

### Google Drive auto backup setup (one-time)

1. Google Cloud console: create a project, enable the **Google Drive API**.
2. OAuth consent screen: External, **published (In production)**. `drive.appdata` is a non-sensitive scope, so publishing needs no Google verification. Testing mode limits sign-in to listed test users *and* expires refresh tokens after 7 days, which brings back weekly reconnects.
3. Credentials → OAuth client ID (Web application). Authorized JavaScript origins: the production origin (`https://benchpress.axerlabs.com`) and `http://localhost:5199`. No redirect URIs (GIS popup code flow).
4. `cp .env.example .env` and fill in `VITE_GOOGLE_CLIENT_ID=<client id>`. `.env` is gitignored, so keep the ID somewhere safe for other machines (it's not secret — it ships in the JS bundle — just not in git).
5. Deploy the sign-in broker (below) and put the printed URL in `.env` as `VITE_AUTH_URL`.

### Sign-in broker (AWS Lambda)

Browser-only Google sign-in gives 1-hour tokens with no silent renewal, so backups used to need a "Reconnect" every session. `server/auth.mjs` uses the OAuth client secret to exchange the sign-in code for a refresh token. It keeps no database: the refresh token is AES-256-GCM sealed under a key only the Lambda has and stored on the user's device, which sends it back to get a fresh access token. Any number of Google accounts work at no extra cost. It runs as one Lambda (`benchpress-auth`, `us-east-1`, arm64, 128 MB) behind a Function URL, inside Lambda's always-free tier.

The client secret never goes through scripts, env vars or git. Store it once yourself: AWS console → Systems Manager → Parameter Store (`us-east-1`) → Create parameter, name `/benchpress/google-client-secret`, tier Standard (free), type **SecureString** (default `aws/ssm` key), value = the `GOCSPX-…` client secret. To rotate it, edit the parameter. Running Lambda instances keep the old value until they recycle; redeploying refreshes them immediately. Until the parameter exists the broker answers `503 client_secret_missing`.

```bash
npm run deploy-auth   # create/update the function; keeps the session key
```

The script creates or updates the IAM role, function, and Function URL. CORS allows the prod and dev origins. It prints `VITE_AUTH_URL=…` for `.env`. Add that URL to `connect-src` in `customHttp.yml`. The script preserves the session key across deploys. Disconnecting in Settings revokes the grant at Google through the broker.

OAuth origins can't be private LAN IPs, so Drive sign-in only works on `localhost` or the deployed domain — not the dev server's `192.168.x.x` network URL. IndexedDB is also per-origin: moving to the deployed domain the first time requires one manual export/import (or a Drive restore).

### GitHub issue reporting setup

In Settings, **Report an issue** creates a public issue in `aritroCoder/benchpress`. The first line becomes its title. Users can attach up to five files with a combined size of 100 MB. Attachments upload to the app's private S3 bucket and appear as download links in the issue.

1. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) scoped to `aritroCoder/benchpress` with **Issues: Read and write**. Store it in AWS Systems Manager Parameter Store (`us-east-1`) as the `SecureString` `/benchpress/github-issue-token` using the default `aws/ssm` key.
2. Run `npm run deploy-auth` to update the existing Function URL and provision the attachment bucket. The function reads the token from Parameter Store. Keep `VITE_AUTH_URL` pointed at the printed Function URL, and add the printed S3 origin to `connect-src` in `customHttp.yml` if deploying to a different account.
3. Deploy the PWA to include the Settings form and updated Content Security Policy. Redeploy the function after rotating the token so instances pick up the new value.

## Commands

```bash
npm run dev          # dev server (supports ?today=YYYY-MM-DD to test week rollover)
npm test             # 121 unit tests (runs under TZ=America/New_York to exercise DST)
npm run build        # tsc + vite build + service worker (offline PWA)
npm run preview      # serve the production build locally
npm run build-seed   # regenerate the repository test fixture
npm run gen-icons    # regenerate public/icon-*.png
npm run deploy       # test + build + ship to prod (see below)
npm run deploy-auth  # create/update the Drive sign-in Lambda (see above)
```

## Deploying (AWS Amplify)

Prod is `https://benchpress.axerlabs.com`, served by Amplify app `benchpress` (`dptwc7b46icuf`, `us-east-1`, branch `main`). The app is **not connected to GitHub** — pushing to `main` deploys nothing. Each release is a local build uploaded as a zip:

```bash
git checkout main && git pull
npm run deploy
```

`scripts/deploy.sh` refuses to run with uncommitted changes or a missing `VITE_GOOGLE_CLIENT_ID`, then does a clean `npm ci`, runs the tests, builds `dist/` (refusing to publish `.env*`, dotfiles or source maps), pushes the security headers in `customHttp.yml` (CSP, frame blocking, HSTS…) with `aws amplify update-app`, zips, and does `aws amplify create-deployment` → upload → `start-deployment`, waiting until the job succeeds. Needs the AWS CLI logged in to account `941904984612` (`aws sts get-caller-identity`) and `zip`. Rollback = check out the older commit and deploy again.

The client ID is inlined at build time, so a build without `.env` ships a Drive backup that can't sign in. The `https://benchpress.axerlabs.com` origin must stay in the OAuth client's Authorized JavaScript origins.

## How it works

- **Week documents** — one IndexedDB record per week (`id` = local Monday, `YYYY-MM-DD`), holding all 7 days and their ordered exercises. Every read is a whole week plus one previous-week lookup, so there are no normalized tables. All mutations are targeted read-modify-write transactions in `src/db/repo.ts` (never whole-doc writes from stale UI state).
- **Targets** (`src/domain/target.ts`) — parsed from the free-text description: `4 sets × 5–8 reps`, `3 × 6–10`, fixed `3 × 8`, and superset sums like `1 set + 1 set + 1 set x 10–15`. Unparseable text (`shoulder warmup`, `2–3 sets`) is progression-ineligible.
- **Progression** (`src/domain/progression.ts`) — an exercise shows **↑ progress** when the last time it was logged (skipped weeks are looked through) it hit the **top** of its rep range on every prescribed set; per-set "last N" reps come from that same session. Matching is one-to-one: `sourceId` lineage first (a rename intentionally breaks the badge), then same-day name, then week-unique name. Weights are never predicted — the app only tells you *when* to add weight, never how much.
- **Rollover** (`src/domain/rollover.ts`) — on first open on/after Sunday, the latest week is deep-copied into the new week, so plan edits (add/remove/rename/reorder) carry forward automatically. Logged weights become next week's "last week" reference. Multi-week gaps do a single jump (no phantom skipped weeks); week/meso numbers count *trained* weeks. 4 weeks = 1 mesocycle; after week 4 the next is Mesocycle N+1, Week 1.
- **First launch** — a new browser starts with an empty plan for the current week. Add exercises in Plan or import your own backup in Settings.
- **Backup** — two layers. Manual: Settings → Export JSON; import validates the structure and auto-downloads a pre-import backup before replacing anything. Automatic: Settings → Connect Google Drive uploads the same export JSON to Drive's hidden `appDataFolder` ~20s after any change (`src/backup/`). On a new device, connect with the same Google account and restore. Sign-in uses the GIS token flow (no backend). Tokens last ~1h and can only be renewed from a tap, so after that backup pauses and a red dot appears on the Settings tab until you tap Reconnect. The backup is bound to the Google account you connected with; signing in as another account is refused until you disconnect. If another device wrote the Drive backup since this device last synced, auto backup pauses and asks you to restore it or overwrite it — this is backup, not sync. Imports and restores are size-capped and rebuilt from known fields only.

## Screens

- **Today** — swipe or tap between days; each exercise is a card with the target, last week's reps + weight, and a labeled row per set. Tap an empty set to log the top of the range, `−`/`+` to adjust, `✕` to clear. Weight is pre-filled from last week and editable. Hitting the top on every set lights up the progress badge with a haptic.
- **Plan** — edit the plan for any week (defaults to the latest): rename exercises, edit targets (with a live parse hint), add/remove/reorder, set the day's split. Edits to the latest week carry forward on the next rollover.
- **History** — every week grouped by mesocycle, read-only with an "edit logs" toggle for fixing past entries.
- **Settings** — export/import/reset, Google Drive auto backup (connect/restore/disconnect), storage persistence status, and GitHub issue reporting with attachments.

## Stack

Vite · React + TypeScript (strict) · Dexie (IndexedDB) with `useLiveQuery` · Motion for animation · vite-plugin-pwa · Inter (bundled, offline) · Vitest. The entire `src/domain/` layer is pure and framework-free.

## Design

Porcelain light theme — warm paper background, ink text, a single terracotta accent used only for meaning (progression, today, top-of-range). Motion is deliberately restrained: short GPU-only transitions, with the progression moment as the one flourish.
