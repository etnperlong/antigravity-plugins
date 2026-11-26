#!/usr/bin/env bash
# Builds dist/<plugin>-<version>.zip from the committed plugin directory and prints its sha256.
# Stored (-0) entries and an mtime pinned to the plugin's last commit make the bytes
# independent of the zlib build, the checkout time, and later marketplace.json commits.
set -euo pipefail

plugin="${1:?usage: scripts/release-archive.sh <plugin>}"
cd "$(dirname "$0")/.."
dir="plugins/$plugin"

if [[ -n "$(git status --porcelain -- "$dir")" ]]; then
  echo "error: $dir has uncommitted changes; the archive is built from HEAD" >&2
  exit 1
fi

version="$(node -p "require('./$dir/plugin.json').version")"
out="dist/$plugin-$version.zip"
mkdir -p dist
git archive --format=zip -0 --mtime="$(git log -1 --format=%cI -- "$dir")" \
  -o "$out" "HEAD:$dir" -- ':!src' ':!tests'
sha256sum "$out"
