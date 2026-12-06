#!/bin/sh
# Builds the macOS Bluetooth helper app with Apple's command-line tools.
# Universal (Apple silicon and Intel), ad-hoc signed.
set -eu
DIR=$(cd "$(dirname "$0")" && pwd)
APP="$DIR/build/InklessBluetooth.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$DIR/Info.plist" "$APP/Contents/Info.plist"
clang -O2 -fobjc-arc -Wall -Wextra -Werror -arch arm64 -arch x86_64 \
  -mmacosx-version-min=13.0 \
  -framework AppKit -framework CoreBluetooth -framework IOBluetooth \
  -o "$APP/Contents/MacOS/InklessBluetooth" "$DIR/main.m" "$DIR/../apple/InklessBLEPipe.m"
codesign --force --sign - "$APP"
"$APP/Contents/MacOS/InklessBluetooth" --selftest
