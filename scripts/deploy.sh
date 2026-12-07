#!/usr/bin/env bash
# Build locally and ship dist/ to AWS Amplify (benchpress.axerlabs.com).
# The Amplify app has no Git connection: pushing to GitHub deploys nothing,
# this script is the only path to prod.
set -euo pipefail
cd "$(dirname "$0")/.."

APP_ID=dptwc7b46icuf
BRANCH=main
export AWS_REGION=us-east-1
ZIP=/tmp/benchpress-dist.zip

[ -z "$(git status --porcelain)" ] || { echo "Working tree is dirty; commit first so prod matches git." >&2; exit 1; }
# vite inlines this at build time; without it the Drive backup ships broken
grep -qs '^VITE_GOOGLE_CLIENT_ID=.' .env || [ -n "${VITE_GOOGLE_CLIENT_ID:-}" ] ||
  { echo "VITE_GOOGLE_CLIENT_ID is not set (copy .env.example to .env)." >&2; exit 1; }

npm test
npm run build
rm -f "$ZIP"
(cd dist && zip -qr "$ZIP" .)

read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" \
  --query '[jobId,zipUploadUrl]' --output text)
curl -fsS -X PUT -H 'Content-Type: application/zip' --upload-file "$ZIP" "$UPLOAD_URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" >/dev/null

echo "Deploying $(git rev-parse --short HEAD) as Amplify job $JOB_ID..."
while :; do
  STATUS=$(aws amplify get-job --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
    --query 'job.summary.status' --output text)
  case "$STATUS" in
    SUCCEED) echo "Live: https://benchpress.axerlabs.com"; exit 0 ;;
    PENDING | RUNNING) sleep 3 ;;
    *) echo "Deployment $JOB_ID ended with $STATUS" >&2; exit 1 ;;
  esac
done
