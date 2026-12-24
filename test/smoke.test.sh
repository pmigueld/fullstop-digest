#!/usr/bin/env bash
# Runs scripts/smoke-check.sh against a fake curl, so nothing reaches the internet.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
secret="fake-secret-for-tests"

mkdir "${work}/bin"
# API=closed: Access refuses posts without the service token. API=open: every post reaches the app.
# API=down: every post fails with a server error. TOKEN=expired: Access refuses the service token too.
cat > "${work}/bin/curl" <<'STUB'
#!/usr/bin/env bash
out=/dev/stdout
headers=/dev/null
echo "curl $*" >> "${LOG}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -H) headers="${2#@}"; shift ;;
    https://*) url="$1" ;;
  esac
  shift
done
credentials=no
if grep -q '^CF-Access-Client-Secret: .' "${headers}"; then credentials=yes; fi
case "${url}" in
  */api/health) printf '{"ok":true,"sha":"%s"}' "${LIVE_SHA:-abcdef1}" > "${out}"; printf 200 ;;
  */api/digests)
    echo "${credentials}" >> "${LOG}.posts"
    if [[ "${API}" == down ]]; then
      printf 'error' > "${out}"; printf 503
    elif [[ "${API}" == open || ( "${credentials}" == yes && "${TOKEN:-valid}" == valid ) ]]; then
      printf '{"error":"unauthorized"}' > "${out}"; printf 401
    else
      printf '<html>Forbidden</html>' > "${out}"; printf 403
    fi ;;
  *)
    if [[ "${HOME_PAGE:-closed}" == open ]]; then printf 'HTTP/2 200\r\n'
    else printf 'HTTP/2 302\r\nlocation: https://team.cloudflareaccess.com/cdn-cgi/access/login\r\n'; fi ;;
esac
STUB
printf '#!/bin/sh\nexit 0\n' > "${work}/bin/sleep"
chmod +x "${work}/bin/curl" "${work}/bin/sleep"

# smoke <pass|fail> <case name> [VAR=value ...]
cases=0
smoke() {
  local want="$1" got=pass
  case_name="$2"
  shift 2
  cases=$((cases+1))
  rm -f "${work}/log" "${work}/log.posts"
  touch "${work}/log" "${work}/log.posts"
  echo "Worker URL: https://fullstop-digest.example.workers.dev" > "${work}/deploy.log"
  (cd "${work}" && env -i PATH="${work}/bin:${PATH}" HOME="${work}" LOG="${work}/log" \
    EXPECTED_SHA=abcdef1234567890 "$@" bash "${root}/scripts/smoke-check.sh") > "${work}/out" 2>&1 || got=fail
  [[ "${got}" == "${want}" ]] || fail "expected ${want}, got ${got}"
  if grep -qF -- "${secret}" "${work}/out" "${work}/log"; then fail "the secret was shown"; fi
}

fail() {
  echo "FAIL: ${case_name}: $1" >&2
  sed 's/^/  | /' "${work}/out" >&2
  exit 1
}

credentials=(CF_ACCESS_CLIENT_ID=fake-id "CF_ACCESS_CLIENT_SECRET=${secret}")

smoke pass "closed API" API=closed
smoke fail "open API" API=open
grep -q "Posting is open to the internet" "${work}/out" || fail "the reason is missing"

smoke pass "closed API, with a service token" API=closed "${credentials[@]}"
[[ "$(sort "${work}/log.posts" | tr '\n' ' ')" == "no yes " ]] || fail "expected one post with the token and one without"
smoke fail "open API, with a service token" API=open "${credentials[@]}"
grep -q "Posting is open to the internet" "${work}/out" || fail "the reason is missing"
smoke fail "expired service token" API=closed TOKEN=expired "${credentials[@]}"

smoke pass "bypass" API=open INGEST_ACCESS=bypass
smoke pass "bypass, with a service token" API=open INGEST_ACCESS=bypass "${credentials[@]}"
smoke fail "bypass set, but the API is closed" API=closed INGEST_ACCESS=bypass

smoke fail "server errors prove nothing" API=down
smoke fail "old version still live" API=closed LIVE_SHA=0000000
smoke fail "pages open without sign-in" API=closed HOME_PAGE=open
smoke fail "only half of the service token" API=closed CF_ACCESS_CLIENT_ID=fake-id
[[ ! -s "${work}/log" ]] || fail "it contacted the app"

echo "smoke-check.sh: all ${cases} cases passed"
