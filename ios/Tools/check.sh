#!/bin/bash
# Type-checks the whole app in about half a minute, without building it.
set -uo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
cd "$(dirname "$0")/.."
files=()
while IFS= read -r file; do files+=("$file"); done < <(find LectureProcessor Shared -name '*.swift')
output=$(xcrun --sdk iphonesimulator swiftc -typecheck -swift-version 5 -target arm64-apple-ios18.0-simulator -D DEBUG \
  -default-isolation MainActor -enable-upcoming-feature NonisolatedNonsendingByDefault -enable-upcoming-feature InferIsolatedConformances \
  -enable-upcoming-feature DisableOutwardActorInference -enable-upcoming-feature InferSendableFromCaptures -enable-upcoming-feature GlobalActorIsolatedTypesUsability \
  -Xfrontend -solver-expression-time-threshold=10 -module-name LectureProcessor -enable-bare-slash-regex "${files[@]}" 2>&1)
status=$?
echo "$output" | grep -E "error:|warning:" | grep -vE "^ +[|]" | sed "s#$PWD/##" | sort -u | head -60
[ "$status" = 0 ] && echo "Type check passed."
exit "$status"
