#!/usr/bin/env bash
set -euo pipefail

# Syncs canonical discoverability topics, description, and homepage to GitHub
# from packaging/github-topics.json. Requires authenticated GitHub CLI (`gh`).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MANIFEST="$ROOT_DIR/packaging/github-topics.json"

if [ ! -f "$MANIFEST" ]; then
  echo "FAIL-CLOSED: Missing manifest $MANIFEST" >&2
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "FAIL-CLOSED: GitHub CLI (gh) is required to publish repository topics." >&2
  exit 1
fi

REPO="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).repository" "$MANIFEST")"
DESC="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).description" "$MANIFEST")"
HOME_URL="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).homepage" "$MANIFEST")"
TOPICS_JSON="$(node -e "const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(JSON.stringify({names:d.names}));" "$MANIFEST")"

echo "Applying repository metadata to $REPO ..."
gh repo edit "$REPO" --description "$DESC" --homepage "$HOME_URL"

echo "Applying $(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).names.length" "$MANIFEST") GitHub topics to $REPO ..."
printf '%s' "$TOPICS_JSON" | gh api -X PUT "repos/$REPO/topics" \
  -H "Accept: application/vnd.github+json" \
  --input - >/dev/null

echo "VERIFIED: Repository metadata and topics synchronized for $REPO."
