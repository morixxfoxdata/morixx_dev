#!/bin/sh
# ブログの dist/ が基準コミットと HEAD で同一かを確かめる。
# きれいな worktree でそれぞれビルドし、基準側は2回ビルドしてビルド自体の決定性も確かめる。
# 使い方: sh editor/test/blog-dist-identical.sh [基準 ref（既定 feat/editor-foundation）]
set -eu
REPO=$(git rev-parse --show-toplevel)
BASE=${1:-feat/editor-foundation}
TMP=$(mktemp -d)
cleanup() {
  git -C "$REPO" worktree remove --force "$TMP/base" 2>/dev/null || true
  git -C "$REPO" worktree remove --force "$TMP/head" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT
build() {
  (cd "$TMP/$1" && rm -rf dist && TZ=UTC npx --no-install astro build >/dev/null 2>&1 && mv dist "$TMP/$2")
}
for side in base head; do
  ref=$BASE; [ "$side" = head ] && ref=HEAD
  git -C "$REPO" worktree add --detach "$TMP/$side" "$ref" >/dev/null 2>&1
  ln -s "$REPO/node_modules" "$TMP/$side/node_modules"
done
build base dist-base-1
build base dist-base-2
build head dist-head
echo "base=$(git -C "$REPO" rev-parse --short "$BASE") head=$(git -C "$REPO" rev-parse --short HEAD) files=$(find "$TMP/dist-head" -type f | wc -l | tr -d ' ')"
diff -r "$TMP/dist-base-1" "$TMP/dist-base-2" >/dev/null && echo "base build is deterministic"
if diff -r "$TMP/dist-base-1" "$TMP/dist-head"; then echo "IDENTICAL: dist/ of $BASE and HEAD"; else echo "DIFFERENT"; exit 1; fi
