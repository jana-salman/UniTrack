#!/usr/bin/env bash
set -euo pipefail

guard="$(dirname "$0")/assert-private-ghcr.sh"
target=ghcr.io/jana-salman/unitrack-private-users

curl() {
  [[ "$1" == --disable && "$*" == *'scope=repository:jana-salman/unitrack-private-users:pull'* &&
     "${*: -1}" == https://ghcr.io/token ]] || return 2
  if [[ "$MOCK_STATUS" == transport-error ]]; then
    return 28
  fi
  printf '%s' "$MOCK_STATUS"
}
export -f curl

for status in 401 403; do
  MOCK_STATUS="$status" bash "$guard" "$target"
done
for status in 200 302 404 429 500 transport-error; do
  if MOCK_STATUS="$status" bash "$guard" "$target" 2>/dev/null; then
    echo "Privacy check accepted $status" >&2
    exit 1
  fi
done
if MOCK_STATUS=403 bash "$guard" ghcr.io/jana-salman/unitrack-users 2>/dev/null; then
  echo 'Privacy check accepted an old package name.' >&2
  exit 1
fi
echo 'Nine GHCR privacy and package allowlist cases passed.'
