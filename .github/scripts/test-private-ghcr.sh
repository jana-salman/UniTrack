#!/usr/bin/env bash
set -euo pipefail

guard="$(dirname "$0")/assert-private-ghcr.sh"
target=ghcr.io/jana-salman/unitrack-ghcr-fixture-users
digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

curl() {
  [[ "$1" == --disable && "$*" == *'scope=repository:jana-salman/unitrack-ghcr-fixture-users:pull'* &&
     "${*: -1}" == https://ghcr.io/token ]] || return 2
  if [[ "$MOCK_STATUS" == transport-error ]]; then
    return 28
  fi
  printf '%s' "$MOCK_STATUS"
}
export -f curl

docker() {
  [[ "$*" == "buildx imagetools inspect --format {{.Manifest.Digest}} $BOOTSTRAP_REF" ]] || return 2
  case "$MOCK_BOOTSTRAP" in
    absent) return 1 ;;
    mismatch) printf '%s' 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' ;;
    present) printf '%s' "${BOOTSTRAP_REF##*@}" ;;
    *) return 2 ;;
  esac
}
export -f docker
export BOOTSTRAP_REF="$target@$digest"

for status in 401 403; do
  MOCK_STATUS="$status" bash "$guard" "$target"
done
for status in 200 302 404 429 500 transport-error; do
  if MOCK_STATUS="$status" bash "$guard" "$target" 2>/dev/null; then
    echo "Privacy check accepted $status" >&2
    exit 1
  fi
done
for old in unitrack-users unitrack-private-users; do
  if MOCK_STATUS=403 bash "$guard" "ghcr.io/jana-salman/$old" 2>/dev/null; then
    echo 'Privacy check accepted a historical or exposed package name.' >&2
    exit 1
  fi
done
MOCK_STATUS=403 MOCK_BOOTSTRAP=present bash "$guard" "$target" "$digest"
for bootstrap in absent mismatch; do
  if MOCK_STATUS=403 MOCK_BOOTSTRAP="$bootstrap" bash "$guard" "$target" "$digest" 2>/dev/null; then
    echo "Privacy check accepted bootstrap state $bootstrap." >&2
    exit 1
  fi
done
if MOCK_STATUS=403 MOCK_BOOTSTRAP=present bash "$guard" "$target" '' 2>/dev/null ||
    MOCK_STATUS=200 MOCK_BOOTSTRAP=present bash "$guard" "$target" "$digest" 2>/dev/null; then
  echo 'Privacy check accepted missing approval or anonymous access.' >&2
  exit 1
fi
echo '15 GHCR privacy, name, and bootstrap cases passed.'
