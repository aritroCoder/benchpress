#!/usr/bin/env bash
# Build locally and ship dist/ to AWS Amplify (benchpress.axerlabs.com).
# The Amplify app has no Git connection: pushing to GitHub deploys nothing,
# this script is the only path to prod.
set -euo pipefail
cd "$(dirname "$0")/.."

APP_ID=dptwc7b46icuf
BRANCH=main
SITE=https://benchpress.axerlabs.com
export AWS_REGION=us-east-1
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
ZIP="$WORK/dist.zip"

[ -z "$(git status --porcelain)" ] || { echo "Working tree is dirty; commit first so prod matches git." >&2; exit 1; }
# vite inlines this at build time; without it the Drive backup ships broken
grep -qs '^VITE_GOOGLE_CLIENT_ID=.' .env || [ -n "${VITE_GOOGLE_CLIENT_ID:-}" ] ||
  { echo "VITE_GOOGLE_CLIENT_ID is not set (copy .env.example to .env)." >&2; exit 1; }
grep -qs '^VITE_AUTH_URL=.' .env || [ -n "${VITE_AUTH_URL:-}" ] ||
  { echo "VITE_AUTH_URL is not set (run npm run deploy-auth)." >&2; exit 1; }

# exactly the lockfile's dependencies, not whatever is lying in node_modules
env -u npm_config_allow_scripts -u npm_config_local_prefix npm ci
npm test
rm -rf dist
npm run build
# gitignored files in public/ get copied into dist/ too; never publish secrets or source maps
LEAKS=$(find dist \( -name '.env*' -o -name '*.map' -o -name '.*' \) -print)
[ -z "$LEAKS" ] || { echo "Refusing to publish:" >&2; echo "$LEAKS" >&2; exit 1; }
(cd dist && zip -qr "$ZIP" .)

aws amplify update-app --app-id "$APP_ID" --custom-headers "$(cat customHttp.yml)" >/dev/null

read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" \
  --query '[jobId,zipUploadUrl]' --output text)
curl -fsS --max-time 300 -X PUT -H 'Content-Type: application/zip' --upload-file "$ZIP" "$UPLOAD_URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" >/dev/null

echo "Deploying $(git rev-parse --short HEAD) as Amplify job $JOB_ID..."
DEADLINE=$((SECONDS + 900))
while :; do
  STATUS=$(aws amplify get-job --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
    --query 'job.summary.status' --output text)
  case "$STATUS" in
    SUCCEED) break ;;
    PENDING | RUNNING)
      [ "$SECONDS" -lt "$DEADLINE" ] || { echo "Deployment $JOB_ID still $STATUS after 15 min" >&2; exit 1; }
      sleep 3
      ;;
    *) echo "Deployment $JOB_ID ended with $STATUS" >&2; exit 1 ;;
  esac
done

curl -fsSI --max-time 30 "$SITE" | grep -qi '^content-security-policy:' ||
  echo "Warning: $SITE is live but not sending the CSP from customHttp.yml yet." >&2
echo "Live: $SITE"
