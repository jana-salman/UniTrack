#!/usr/bin/env bash
set -euo pipefail

reference=${1:-}
if [[ ! "$reference" =~ ^ghcr\.io/jana-salman/unitrack-private-(web|users|equipment|loans)$ ]]; then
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
