#!/bin/bash
# Builds the app and takes screenshots of screens on the preview server.
#   LP_DEVICE=<simulator id> ios/Tools/shoot.sh out/dir "tab/today" "pack/<id>?dark" ...
# Routes are in PreviewLaunch (App/RootView.swift). Env: LP_PORT server port (5199),
# LP_WAIT seconds before each shot (7), LP_WORK build folder, LP_SKIP_BUILD=1.
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$1"; shift
device="${LP_DEVICE:?set LP_DEVICE to a booted simulator}"
work="${LP_WORK:-${TMPDIR:-/tmp}/lecture-processor-ios}"
id="com.lectureprocessor.preview"
mkdir -p "$work" "$out"
if [ -z "${LP_SKIP_BUILD:-}" ]; then
  if ! xcodebuild -project "$root/LectureProcessor.xcodeproj" -scheme LectureProcessor -configuration Debug -sdk iphonesimulator \
      -destination "generic/platform=iOS Simulator" -derivedDataPath "$work/screenshots" ARCHS=arm64 APP_BUNDLE_IDENTIFIER="$id" \
      COMPILER_INDEX_STORE_ENABLE=NO build > "$work/build.log" 2>&1; then
    grep -E "error:" "$work/build.log" | sort -u | head -40; exit 1
  fi
fi
xcrun simctl install "$device" "$work/screenshots/Build/Products/Debug-iphonesimulator/LectureProcessor.app"
for item in "$@"; do
  route="${item%%\?*}"; style=light; [[ "$item" == *"?dark" ]] && style=dark
  xcrun simctl ui "$device" appearance "$style"
  xcrun simctl launch --terminate-running-process "$device" "$id" -LPBaseURL "http://127.0.0.1:${LP_PORT:-5199}" -LPAutoSignIn YES -LPRoute "$route" -theme system >/dev/null
  sleep "${LP_WAIT:-7}"
  file="$out/$(echo "$item" | tr '/?' '__').png"
  xcrun simctl io "$device" screenshot "$file" >/dev/null 2>&1
  echo "$file"
done
xcrun simctl terminate "$device" "$id" >/dev/null 2>&1 || true
