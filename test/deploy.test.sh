#!/usr/bin/env bash
# Runs scripts/deploy.sh against a fake curl and npx, so nothing reaches Cloudflare.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
token="fake-token-for-tests"
app="${work}/app"
config="${app}/wrangler.deploy.toml"

mkdir "${work}/bin"
cat > "${work}/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo "curl $*" >> "${LOG}"
cat >> "${LOG}.stdin"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --data) payload="$2"; shift ;;
    https://*) url="$1" ;;
  esac
  shift
done
if [[ -n "$FAIL_PATH" && "$url" == *"$FAIL_PATH" ]]; then exit 22; fi
case "${url}" in
  */workers/subdomain) result='{"subdomain":"example"}' ;;
  */d1/database) result='{"uuid":"11111111-2222-3333-4444-555555555555"}' ;;
  */d1/database*) result='[{"name":"fullstop-digest","uuid":"11111111-2222-3333-4444-555555555555"}]' ;;
  */access/organizations) result='{"auth_domain":"team.cloudflareaccess.com"}' ;;
  */access/service_tokens\?*) result='[{"client_id":"provided","id":"previous-id","expires_at":"2099-01-01T00:00:00Z"}]' ;;
  */access/service_tokens) result='{"id":"service-id","client_id":"new-client","client_secret":"new-private-value","expires_at":"2099-01-01T00:00:00Z"}' ;;
  */access/apps\?*) result="${APPS:-[]}" ;;
  */access/apps*) result="$(jq -c '. + {aud:"aud-from-api"}' <<<"$payload")" ;;
  *) exit 1 ;;
esac
if [[ "$NO_EXPIRY" == yes && "$url" == */access/service_tokens ]]; then result="$(jq 'del(.expires_at)' <<<"$result")"; fi
printf '{"success":true,"result":%s}' "$result"
STUB
cat > "${work}/bin/npx" <<'STUB'
#!/usr/bin/env bash
echo "npx $*" >> "${LOG}"
STUB
chmod +x "${work}/bin/curl" "${work}/bin/npx"

fail() {
  echo "FAIL: ${case_name}: $1" >&2
  sed 's/^/  | /' "${work}/out" >&2
  exit 1
}

# deploy <case name> [VAR=value ...] runs a fresh copy of the script and sets ${status}.
cases=0
deploy() {
  cases=$((cases+1))
  case_name="$1"
  shift
  rm -rf "${app}" "${work}/log" "${work}/log.stdin"
  mkdir "${app}"
  cp -R "${root}/src" "${root}/scripts" "${root}/wrangler.toml" "${app}/"
  touch "${work}/log" "${work}/log.stdin"
  mkdir "$app/.deploy"
  touch "$config.bak" "$app/.deploy/auth-headers.bak"
  status=0
  env -i PATH="${work}/bin:${PATH}" HOME="${work}" LOG="${work}/log" \
    CLOUDFLARE_API_TOKEN="${token}" CLOUDFLARE_ACCOUNT_ID="account" "$@" \
    bash "${app}/scripts/deploy.sh" > "${work}/out" 2>&1 || status=$?
}

has() {
  grep -qF -- "$2" "$1" || fail "expected '$2' in $(basename "$1")"
}

has_not() {
  if grep -qF -- "$2" "$1"; then fail "did not expect '$2' in $(basename "$1")"; fi
}

expect_deployed() {
  [[ "${status}" -eq 0 ]] || fail "exit ${status}"
  cmp -s "${root}/wrangler.toml" "${app}/wrangler.toml" || fail "wrangler.toml was edited"
  has "${work}/log.stdin" "Authorization: Bearer ${token}"
  has_not "${work}/log" "${token}"
  has_not "${work}/out" "${token}"
  has "${work}/log" "wrangler deploy --config wrangler.deploy.toml"
  if grep '^npx' "${work}/log" | grep -qvF -- '--config wrangler.deploy.toml'; then
    fail "a wrangler command used the tracked config"
  fi
  has "${config}" 'database_id = "11111111-2222-3333-4444-555555555555"'
  has "${work}/out" "secret put INGEST_TOKEN --config wrangler.deploy.toml"
}

access=(ACCESS_TEAM_DOMAIN=team.cloudflareaccess.com ACCESS_AUD=aud-from-env)

deploy "with Access values and an email" "${access[@]}" ACCESS_EMAIL=owner+reader@example.com
expect_deployed
has "${config}" 'ACCESS_AUD = "aud-from-env"'
has "${config}" 'ACCESS_EMAIL = "owner+reader@example.com"'
has_not "${work}/out" "owner+reader"
has_not "${work}/log" "/access/"

deploy "with Access values and no email" "${access[@]}"
[[ "$status" -ne 0 ]] || fail "missing owner accepted"
has_not "$work/log" "npx"

deploy "creating the Access applications" ACCESS_EMAIL=owner@example.com
expect_deployed
has "${config}" 'ACCESS_TEAM_DOMAIN = "team.cloudflareaccess.com"'
has "${config}" 'ACCESS_AUD = "aud-from-api"'
has "${config}" 'ACCESS_EMAIL = "owner@example.com"'

has "$work/out" "Worker URL: https://fullstop-digest.example.workers.dev"
has "$work/log" '"decision":"non_identity"'
has "$work/log" '"service_token":{"token_id":"service-id"}'
has "$work/log" 'workers.dev/api/health'
has "$app/.deploy/auth-headers" "CF-Access-Client-Secret: new-private-value"
has_not "$work/out" "new-private-value"
has_not "$work/log" "new-private-value"
has "$work/out" "2099-01-01"
has "$work/out" "Using existing D1 database fullstop-digest."
[[ "$(node -p "require('fs').statSync('$app/.deploy/auth-headers').mode & 511")" == 384 ]] || fail "file permissions"

for email in 'a"b@example.com' 'a|b@example.com' 'a&b@example.com' 'nobody' 'a@b'; do
  deploy "refusing the email ${email}" "${access[@]}" "ACCESS_EMAIL=${email}"
  [[ "${status}" -ne 0 ]] || fail "the address was accepted"
  [[ ! -s "${work}/log" ]] || fail "something ran before the address was refused"
done

deploy "with only one Access value" ACCESS_EMAIL=user@example.org ACCESS_AUD=aud-from-env
[[ "${status}" -ne 0 ]] || fail "it deployed"
has_not "${work}/log" "npx"

owner=ACCESS_EMAIL=user@example.org
deploy "explicit bypass" "$owner" INGEST_ACCESS=bypass
expect_deployed
has "$work/log" '"decision":"bypass"'
has_not "$work/log" "service_tokens"

deploy "provided token" "$owner" CF_ACCESS_CLIENT_ID=provided CF_ACCESS_CLIENT_SECRET=provided-secret
expect_deployed
has "$work/log" '"token_id":"previous-id"'
has_not "$work/log" "provided-secret"
has "$app/.deploy/auth-headers" "provided-secret"

existing='[{"name":"fullstop-digest-api","id":"existing","type":"self_hosted","destinations":[{"uri":"fullstop-digest.example.workers.dev/api/digests"}],"policies":[{"decision":"non_identity","include":[{"service_token":{"token_id":"service-id"}}]}]}]'
deploy "cannot bypass existing policy" "$owner" INGEST_ACCESS=bypass "APPS=$existing"
[[ "$status" -ne 0 ]] || fail "downgrade permitted"
has "$work/out" "Refusing to downgrade"
has_not "$work/log" "-X PUT"

deploy "missing existing credentials" "$owner" "APPS=$existing"
[[ "$status" -ne 0 ]] || fail "orphan service token created"
has_not "$work/log" "/access/service_tokens"

deploy "reuse service policy" "$owner" "APPS=${existing/service-id/previous-id}" CF_ACCESS_CLIENT_ID=provided CF_ACCESS_CLIENT_SECRET=provided-secret
expect_deployed
has_not "$work/log" "-X PUT"

hardened="$(jq -c '.[0].policies[0].require=[{"country":{"country_code":"NZ"}}]' <<<"$existing")"
deploy "preserve additional policy restrictions" "$owner" "APPS=$hardened"
[[ "$status" -ne 0 ]] || fail "custom policy overwritten"
has_not "$work/log" "-X PUT"

deploy "same name different destination" "$owner" "APPS=${existing/example.workers.dev/other.workers.dev}"
[[ "$status" -ne 0 ]] || fail "destination mismatch accepted"
has_not "$work/log" "-X PUT"

deploy "custom configuration" "$owner" WORKER_NAME=custom D1_NAME=journal TIME_ZONE=America/New_York \
  IMAGE_HOSTS=images.example.org,pbs.twimg.com ACCESS_APP_NAME=reader ACCESS_API_APP_NAME=poster
expect_deployed
has "$config" 'name = "custom"'
has "$config" 'TIME_ZONE = "America/New_York"'
has "$config" 'IMAGE_HOSTS = "images.example.org,pbs.twimg.com"'
has "$config" 'database_name = "journal"'
has "$work/out" "Created D1 database journal."
has "$work/log" 'migrations apply journal --remote'
has "$work/log" '"name":"poster"'
has "$work/log" '"name":"reader"'
has "$work/out" 'https://custom.example.workers.dev'

deploy "CI" "$owner" "${access[@]}" GITHUB_ACTIONS=true
expect_deployed
has "$work/out" "::add-mask::https://"
has_not "$work/out" "user@example.org"
has_not "$work/out" "team.cloudflareaccess.com"

for bad in "TIME_ZONE=Mars/Olympus" 'WORKER_NAME=../bad' 'D1_NAME=db&bad' 'IMAGE_HOSTS=*.test' \
  'IMAGE_HOSTS=https://cdn.test' 'IMAGE_HOSTS=cdn.test:80' 'INGEST_ACCESS=open'; do
  deploy "bad config" "$owner" "$bad"
  [[ "$status" -ne 0 && ! -s "$work/log" ]] || fail "bad input accepted"
done
deploy "token without expiry" "$owner" NO_EXPIRY=yes
expect_deployed
has "$work/out" "never expires"
for missing in /access/organizations /workers/subdomain; do
  deploy "missing $missing" "$owner" "FAIL_PATH=$missing"
  [[ "$status" -ne 0 ]] || fail "setup failure ignored"
  has "$work/out" "API token permissions"
  if [[ "$missing" == /access/organizations ]]; then
    has "$work/out" "Enable Zero Trust"
  else
    has "$work/out" "Enable a workers.dev subdomain"
  fi
done
echo "deploy.sh: all $cases cases passed"
