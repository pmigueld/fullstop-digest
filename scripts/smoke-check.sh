#!/usr/bin/env bash
# Checks the live app after a deploy. Reads the address from deploy.log in the current folder.
set -euo pipefail

url="$(sed -n 's/^Worker URL: //p' deploy.log | tail -n 1)"
if [[ ! "${url}" =~ ^https://[a-z0-9.-]+\.workers\.dev$ ]]; then
  echo "Could not read the worker URL from deploy output." >&2
  exit 1
fi

client_id="${CF_ACCESS_CLIENT_ID:-}"
client_secret="${CF_ACCESS_CLIENT_SECRET:-}"
if [[ -n "${client_id}" && -z "${client_secret}" || -z "${client_id}" && -n "${client_secret}" ]]; then
  echo "Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET, or neither." >&2
  exit 1
fi

umask 077
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# Optional Access service token. Send only to the two API endpoints.
# An empty header file (/dev/null) sends nothing extra.
headers=/dev/null
if [[ -n "${client_id}" ]]; then
  headers="${work}/headers"
  printf 'CF-Access-Client-Id: %s\nCF-Access-Client-Secret: %s\n' "${client_id}" "${client_secret}" > "${headers}"
fi

# post <header file> sends a post without INGEST_TOKEN, so nothing is ever saved.
# It sets ${code}, and ${from_worker} to true if the app itself refused, not Access.
post() {
  local reason
  : > "${work}/post.json"
  code="$(curl -sS -o "${work}/post.json" -w "%{http_code}" -X POST -H "@$1" "${url}/api/digests" || true)"
  reason="$(jq -r '.error // empty' "${work}/post.json" 2>/dev/null || true)"
  from_worker=false
  if [[ "${code}" == 401 && "${reason}" == unauthorized ]]; then from_worker=true; fi
}

expected="${EXPECTED_SHA:0:7}"
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  : > "${work}/health.json"
  health_code="$(curl -sS -o "${work}/health.json" -w "%{http_code}" -H "@${headers}" "${url}/api/health" || true)"
  sha=""
  if [[ "${health_code}" == 200 ]]; then
    sha="$(jq -r '.sha // empty' "${work}/health.json" 2>/dev/null || true)"
  fi

  home_headers="$(curl -sS -D - -o /dev/null "${url}/" || true)"
  home_code="$(printf '%s' "${home_headers}" | awk 'BEGIN{code=""} /^HTTP/{code=$2;sub(/\r$/,"",code)} END{print code}')"
  location="$(printf '%s' "${home_headers}" | awk 'tolower($1)=="location:"{sub(/\r$/,""); print substr($0, 11); exit}')"

  # Always post without the service token. Only bypass may let that reach the app.
  post /dev/null
  open_code="${code}"
  open_ok=false
  if [[ "${INGEST_ACCESS:-}" == bypass ]]; then
    open_ok="${from_worker}"
  elif [[ "${code}" =~ ^[34][0-9]{2}$ && "${from_worker}" == false ]]; then
    open_ok=true
  fi

  # With the service token, the same post must reach the app.
  token_code="not checked"
  token_ok=true
  if [[ -n "${client_id}" ]]; then
    post "${headers}"
    token_code="${code}"
    token_ok="${from_worker}"
  fi

  result="health ${health_code} sha ${sha:-none}; home ${home_code:-none}; post without service token ${open_code:-none}; with it ${token_code:-none}"
  if [[ "${health_code}" == 200 && "${sha}" == "${expected}" \
    && ( "${home_code}" == 302 || "${home_code}" == 303 ) && "${location}" == *cloudflareaccess.com* \
    && "${open_ok}" == true && "${token_ok}" == true ]]; then
    echo "Passed: ${result}."
    exit 0
  fi
  echo "Attempt ${attempt}: ${result}."
  sleep 6
done

if [[ "${INGEST_ACCESS:-}" != bypass && "${open_code}" == 401 && "${open_ok}" == false ]]; then
  echo "Posting is open to the internet: the app answered without a service token. Check the -api application in Cloudflare Access." >&2
fi
echo "Smoke check failed for ${url}." >&2
exit 1
