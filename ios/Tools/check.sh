#!/bin/bash
# Type-checks the whole app in about a quarter of a minute, without building it: for the iPhone, or with "mac" for the Mac.
set -uo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
cd "$(dirname "$0")/.."
if [ "${1:-}" = mac ]; then sdk=macosx target=arm64-apple-macos15.0; else sdk=iphonesimulator target=arm64-apple-ios18.0-simulator; fi
files=()
while IFS= read -r file; do files+=("$file"); done < <(find LectureProcessor Shared -name '*.swift')
output=$(xcrun --sdk $sdk swiftc -typecheck -enable-batch-mode -j"$(sysctl -n hw.perflevel0.logicalcpu)" -swift-version 5 -target $target -D DEBUG \
  -default-isolation MainActor -enable-upcoming-feature NonisolatedNonsendingByDefault -enable-upcoming-feature InferIsolatedConformances \
  -enable-upcoming-feature DisableOutwardActorInference -enable-upcoming-feature InferSendableFromCaptures -enable-upcoming-feature GlobalActorIsolatedTypesUsability \
  -Xfrontend -solver-expression-time-threshold=10 -module-name LectureProcessor -enable-bare-slash-regex "${files[@]}" 2>&1)
status=$?
echo "$output" | grep -E "error:|warning:" | grep -vE "^ +[|]" | sed "s#$PWD/##" | sort -u | head -60
[ "$status" = 0 ] && echo "Type check passed."
exit "$status"
