#!/usr/bin/env bash
set -euo pipefail

reference=${1:-}
if [[ ! "$reference" =~ ^ghcr\.io/jana-salman/unitrack-ghcr-[a-z0-9]{1,20}-(web|users|equipment|loans)$ ]]; then
  echo 'Unapproved GHCR package.' >&2
  exit 1
fi
package=${reference#ghcr.io/}

# No Docker credentials or curl configuration are used for this probe.
status=$(curl --disable --silent --show-error --max-time 15 --output /dev/null \
  --write-out '%{http_code}' --get --data-urlencode 'service=ghcr.io' \
  --data-urlencode "scope=repository:$package:pull" https://ghcr.io/token)
case "$status" in
  401|403) ;;
  *) echo "GHCR did not deny anonymous pulls for $package (HTTP $status)." >&2; exit 1 ;;
esac

# A 401/403 alone also occurs for an unused name. Before an application push,
# prove the owner-approved bootstrap digest already exists in this repository.
if (( $# > 1 )); then
  bootstrap=$2
  if [[ ! "$bootstrap" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo 'A complete owner-approved bootstrap digest is required.' >&2
    exit 1
  fi
  actual=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$reference@$bootstrap")
  if [[ "$actual" != "$bootstrap" ]]; then
    echo 'The owner-approved bootstrap digest could not be verified.' >&2
    exit 1
  fi
fi
