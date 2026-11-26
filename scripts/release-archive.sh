#!/usr/bin/env bash
# Builds dist/<plugin>-<version>.zip from the committed plugin directory plus a fresh build of its
# scripts, and prints its sha256. Stored (-0) entries and an mtime pinned to the plugin's last commit
# make the bytes independent of the zlib build, the build time, and later marketplace.json commits.
set -euo pipefail

plugin="${1:?usage: scripts/release-archive.sh <plugin>}"
cd "$(dirname "$0")/.."
dir="plugins/$plugin"

if [[ -n "$(git status --porcelain -- "$dir")" ]]; then
  echo "error: $dir has uncommitted changes; the archive is built from HEAD" >&2
  exit 1
fi

# Rebuild from scratch so stale bundles never ship.
rm -rf "$dir/scripts"
bun run build >&2
if [[ -n "$(git status --porcelain -- "$dir")" ]]; then
  echo "error: the build changed tracked files in $dir; commit them first" >&2
  exit 1
fi

version="$(node -p "require('./$dir/plugin.json').version")"
out="dist/$plugin-$version.zip"
mkdir -p dist
add_files=()
shopt -s nullglob # declarative plugins have no scripts/
for file in "$dir"/scripts/*; do add_files+=("--add-file=$file"); done
git archive --format=zip -0 --mtime="$(git log -1 --format=%cI -- "$dir")" -o "$out" \
  --prefix=scripts/ "${add_files[@]}" --prefix= "HEAD:$dir" -- ':!src' ':!tests'
sha256sum "$out"
