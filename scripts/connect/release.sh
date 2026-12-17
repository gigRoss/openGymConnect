#!/usr/bin/env bash
# Builds and signs openGym Connect, this fork's own Android APK, and publishes it as a GitHub
# release of the fork. Installed phones then update themselves from there (lib/update.js).
#
#   scripts/connect/release.sh             builds and signs, into ~/.opengym-connect/out
#   scripts/connect/release.sh --publish   the same, then creates the GitHub release
#
# Version: upstream's plus a two-digit build number, 1.4.7 -> 1.4.701, 1.4.702, ... and 1.4.801
# after merging upstream's 1.4.8. The updater compares three numbers, so each one is newer than
# the last. The number is the next free one after the fork's published releases.
#
# The signing key lives in $CONNECT_HOME (default ~/.opengym-connect), never in the repository.
# KEEP IT: an update signed with another key does not install over the app.
# The media stay the repository's 180 px ones with their notice (NOTICE.md).
set -euo pipefail

PUBLISH=0
case "${1:-}" in
  '') ;;
  --publish) PUBLISH=1 ;;
  *) echo "usage: $0 [--publish]" >&2; exit 2 ;;
esac

REPO=${CONNECT_REPO:-gigRoss/openGymConnect}
CONNECT_HOME=${CONNECT_HOME:-$HOME/.opengym-connect}
KS=$CONNECT_HOME/connect.keystore
PASS=$CONNECT_HOME/password
OUT=$CONNECT_HOME/out
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
export JAVA_HOME=${CONNECT_JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}

for f in "$KS" "$PASS"; do [ -f "$f" ] || { echo "missing $f (the signing key)" >&2; exit 1; }; done
[ -x "$JAVA_HOME/bin/java" ] || { echo "no Java 21 in $JAVA_HOME" >&2; exit 1; }
BT=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
cd "$ROOT"

# A published APK must match source anyone can read (AGPL): committed and pushed first.
if [ "$PUBLISH" = 1 ]; then
  [ -z "$(git status --porcelain)" ] || { echo "uncommitted changes: commit them first" >&2; exit 1; }
  git fetch -q origin
  [ -n "$(git branch -r --contains HEAD)" ] || { echo "HEAD is not on GitHub: push it first" >&2; exit 1; }
fi

BASE=$(node -p "require('./frontend/package.json').version")
TAGS=$(gh release list -R "$REPO" --limit 200 --json tagName --jq '.[].tagName')
LAST=$(printf '%s\n' "$TAGS" | grep -E "^v${BASE//./\\.}[0-9]{2}$" | sort -V | tail -1 || true)
N=1
[ -z "$LAST" ] || N=$((10#${LAST: -2} + 1))
[ "$N" -le 99 ] || { echo "no build number left for $BASE" >&2; exit 1; }
VER=$BASE$(printf '%02d' "$N")
IFS=. read -r MAJOR MINOR PATCH <<< "$VER"
CODE=$((MAJOR * 10000000 + MINOR * 100000 + PATCH))
APK=openGym-Connect-$VER.apk
echo "openGym Connect $VER (versionCode $CODE)"

cd "$ROOT/frontend"
[ -d node_modules ] && [ node_modules/.package-lock.json -nt package-lock.json ] || npm ci
# `npm run build:mobile` step by step, with Android alone: its `cap sync` also does iOS, which
# needs CocoaPods.
CONNECT_VERSION=$VER VITE_UPDATE_REPO=$REPO VITE_APK_VARIANT=standard VITE_MOBILE=1 npx vite build
node scripts/check-season-clock.mjs dist
node ../scripts/catalogue/stage-media.mjs dist
npx cap sync android
rm -rf ios/App/App/public   # a generated copy from an older sync would fail the check below
node scripts/check-mobile-bundle.mjs
(cd android && ./gradlew --no-daemon :app:assembleSideloadRelease \
  "-PconnectVersionName=$VER" "-PconnectVersionCode=$CODE")

mkdir -p "$OUT"
rm -f "$OUT"/openGym-Connect-*.apk "$OUT"/openGym-Connect-*.apk.sha256
"$BT/zipalign" -f -p 4 android/app/build/outputs/apk/sideload/release/app-sideload-release-unsigned.apk "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass "file:$PASS" --ks-key-alias connect --out "$OUT/$APK" "$OUT/aligned.apk"
rm -f "$OUT/aligned.apk" "$OUT/$APK.idsig"
"$BT/apksigner" verify --print-certs "$OUT/$APK" | grep 'SHA-256'
(cd "$OUT" && shasum -a 256 "$APK" > "$APK.sha256")
ls -lh "$OUT/$APK"

if [ "$PUBLISH" = 1 ]; then
  cd "$ROOT"
  # A draft until both files are up: a phone never sees a release without its checksum.
  gh release create "v$VER" "$OUT/$APK" "$OUT/$APK.sha256" -R "$REPO" --draft \
    --target "$(git rev-parse HEAD)" --title "openGym Connect $VER" \
    --notes "Personal build of the openGym fork, based on openGym $BASE. Exercise media: see NOTICE.md."
  gh release edit "v$VER" -R "$REPO" --draft=false --latest
fi
