#!/bin/bash
# Runs the unit tests in a simulator, or on this Mac. Optional arguments are suite names.
#   LP_DEVICE=<simulator id> ios/Tools/test.sh FocusRunTests
#   LP_DEVICE=mac ios/Tools/test.sh
# On a Mac the tests have an identity of their own, so they never see the files, the sign-in or the calendar of the real app.
# The Library server tests also need the preview server, and the audio tests the microphone:
#   xcrun simctl spawn <id> defaults write com.lectureprocessor.ios LPBaseURL http://127.0.0.1:5199
#   xcrun simctl privacy <id> grant microphone com.lectureprocessor.ios
set -uo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="${LP_WORK:-${TMPDIR:-/tmp}/lecture-processor-ios}"
mkdir -p "$work"
only=(); for suite in "$@"; do only+=("-only-testing:LectureProcessorTests/$suite"); done
# One suite at a time: some share the audio player and the screen.
if [ "${LP_DEVICE:?set LP_DEVICE to a simulator, or to mac}" = mac ]; then
  destination="platform=macOS,arch=arm64" identity=(APP_BUNDLE_IDENTIFIER=com.lectureprocessor.mactests)
else
  destination="platform=iOS Simulator,id=$LP_DEVICE" identity=()
fi
xcodebuild test -parallel-testing-enabled NO -project "$root/LectureProcessor.xcodeproj" -scheme LectureProcessor \
  -destination "$destination" ${identity[@]+"${identity[@]}"} -derivedDataPath "$work/tests" ${only[@]+"${only[@]}"} > "$work/test.log" 2>&1
status=$?
grep -E "error:|✘|Test run with|\*\* TEST" "$work/test.log" | sort -u | head -40
exit $status
