#!/usr/bin/env bash
# Deploy the Drive sign-in and issue-reporting Lambda with its Function URL and
# attachment bucket. Prints the URL to put in .env as VITE_AUTH_URL.
#
# The OAuth client secret is never handled here: the owner stores it once as an SSM
# SecureString named $PARAM (AWS console → Systems Manager → Parameter Store), and the
# function reads it at runtime. Until then the broker answers 503 client_secret_missing.
# SESSION_KEY is generated once and kept across deploys; rotating it signs every user out.
set -euo pipefail
cd "$(dirname "$0")/.."

FN=benchpress-auth
ROLE=benchpress-auth-role
PARAM=/benchpress/google-client-secret
GITHUB_PARAM=/benchpress/github-issue-token
export AWS_REGION=us-east-1
ORIGINS=https://benchpress.axerlabs.com,http://localhost:5199
CLIENT_ID=$(grep -s '^VITE_GOOGLE_CLIENT_ID=' .env | cut -d= -f2- || true)
[ -n "$CLIENT_ID" ] || { echo "VITE_GOOGLE_CLIENT_ID missing from .env" >&2; exit 1; }
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REPORT_BUCKET=benchpress-issue-attachments-$ACCOUNT

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

exists() { aws lambda get-function --function-name "$FN" >/dev/null 2>&1; }

if exists; then
  aws lambda get-function-configuration --function-name "$FN" --query 'Environment.Variables' --output json >"$TMP/old.json"
else
  echo '{}' >"$TMP/old.json"
fi
KEY=$(node -e 'process.stdout.write(require(process.argv[1]).SESSION_KEY ?? require("crypto").randomBytes(32).toString("base64"))' "$TMP/old.json")

# env file instead of CLI args so the session key never shows up in `ps`
KEY="$KEY" CLIENT_ID="$CLIENT_ID" ORIGINS="$ORIGINS" PARAM="$PARAM" \
  REPORT_BUCKET="$REPORT_BUCKET" GITHUB_PARAM="$GITHUB_PARAM" node -e '
  const e = process.env
  process.stdout.write(JSON.stringify({ Variables: {
    GOOGLE_CLIENT_ID: e.CLIENT_ID, CLIENT_SECRET_PARAM: e.PARAM, SESSION_KEY: e.KEY, ALLOWED_ORIGINS: e.ORIGINS,
    REPORT_BUCKET: e.REPORT_BUCKET, GITHUB_TOKEN_PARAM: e.GITHUB_PARAM } }))' >"$TMP/env.json"

node_modules/.bin/esbuild server/auth.mjs --bundle --platform=node --target=node22 --format=cjs \
  --external:@aws-sdk/client-ssm --outfile="$TMP/index.js"
(cd "$TMP" && zip -q fn.zip index.js)

if ! aws s3api head-bucket --bucket "$REPORT_BUCKET" --expected-bucket-owner "$ACCOUNT" >/dev/null 2>&1; then
  aws s3api create-bucket --bucket "$REPORT_BUCKET" >/dev/null
fi
aws s3api put-public-access-block --bucket "$REPORT_BUCKET" --expected-bucket-owner "$ACCOUNT" \
  --public-access-block-configuration 'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true'
aws s3api put-bucket-lifecycle-configuration --bucket "$REPORT_BUCKET" --expected-bucket-owner "$ACCOUNT" \
  --lifecycle-configuration '{"Rules":[{"ID":"expire-drafts","Status":"Enabled","Filter":{"Prefix":"pending/"},"Expiration":{"Days":1}}]}'
UPLOAD_CORS=$(ORIGINS="$ORIGINS" node -e 'process.stdout.write(JSON.stringify({ CORSRules: [{
  AllowedOrigins: process.env.ORIGINS.split(","), AllowedMethods: ["POST"], AllowedHeaders: ["content-type"], MaxAgeSeconds: 3600 }] }))')
aws s3api put-bucket-cors --bucket "$REPORT_BUCKET" --expected-bucket-owner "$ACCOUNT" --cors-configuration "$UPLOAD_CORS"

if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" \
    --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  sleep 10 # new roles take a moment before Lambda can assume them
fi
ROLE_ARN=$(aws iam get-role --role-name "$ROLE" --query Role.Arn --output text)
# read access to exactly one parameter; the AWS-managed aws/ssm key decrypts it via SSM
aws iam put-role-policy --role-name "$ROLE" --policy-name read-client-secret --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameter\",\"Resource\":\"arn:aws:ssm:$AWS_REGION:$ACCOUNT:parameter$PARAM\"}]}"
aws iam put-role-policy --role-name "$ROLE" --policy-name issue-reports --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[
    {\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameter\",\"Resource\":\"arn:aws:ssm:$AWS_REGION:$ACCOUNT:parameter$GITHUB_PARAM\"},
    {\"Effect\":\"Allow\",\"Action\":\"s3:ListBucket\",\"Resource\":\"arn:aws:s3:::$REPORT_BUCKET\"},
    {\"Effect\":\"Allow\",\"Action\":[\"s3:GetObject\",\"s3:PutObject\",\"s3:DeleteObject\"],\"Resource\":[\"arn:aws:s3:::$REPORT_BUCKET/pending/*\",\"arn:aws:s3:::$REPORT_BUCKET/reports/*\"]}]}"

if exists; then
  aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$TMP/fn.zip" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FN"
  aws lambda update-function-configuration --function-name "$FN" --timeout 30 --environment "file://$TMP/env.json" >/dev/null
else
  aws lambda create-function --function-name "$FN" --runtime nodejs22.x --architectures arm64 \
    --handler index.handler --role "$ROLE_ARN" --memory-size 128 --timeout 30 \
    --zip-file "fileb://$TMP/fn.zip" --environment "file://$TMP/env.json" >/dev/null
  aws logs create-log-group --log-group-name "/aws/lambda/$FN" 2>/dev/null || true
  aws logs put-retention-policy --log-group-name "/aws/lambda/$FN" --retention-in-days 7
fi
aws lambda wait function-updated-v2 --function-name "$FN"

CORS=$(ORIGINS="$ORIGINS" node -e 'process.stdout.write(JSON.stringify({
  AllowOrigins: process.env.ORIGINS.split(","), AllowMethods: ["POST"], AllowHeaders: ["content-type"], MaxAge: 86400 }))')
if aws lambda get-function-url-config --function-name "$FN" >/dev/null 2>&1; then
  aws lambda update-function-url-config --function-name "$FN" --auth-type NONE --cors "$CORS" >/dev/null
else
  aws lambda create-function-url-config --function-name "$FN" --auth-type NONE --cors "$CORS" >/dev/null
  aws lambda add-permission --function-name "$FN" --statement-id public-url --action lambda:InvokeFunctionUrl \
    --principal '*' --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$FN" --statement-id public-url-invoke --action lambda:InvokeFunction \
    --principal '*' --invoked-via-function-url >/dev/null
fi

echo "VITE_AUTH_URL=$(aws lambda get-function-url-config --function-name "$FN" --query FunctionUrl --output text)"
echo "Report upload CSP origin: https://$REPORT_BUCKET.s3.$AWS_REGION.amazonaws.com"
[ "$(aws ssm get-parameter --name "$PARAM" --query Parameter.Type --output text 2>/dev/null)" = SecureString ] ||
  echo "Next: store the OAuth client secret as SecureString $PARAM ($AWS_REGION) in Parameter Store." >&2
[ "$(aws ssm get-parameter --name "$GITHUB_PARAM" --query Parameter.Type --output text 2>/dev/null)" = SecureString ] ||
  echo "Next: store the GitHub issue token as SecureString $GITHUB_PARAM ($AWS_REGION) in Parameter Store." >&2
