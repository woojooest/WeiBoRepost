#!/bin/zsh
# Assemble WeiBoRepost.app from this checkout: build-app.sh <node binary> <node LICENSE> <output .app>
# The shell is built for Apple silicon and Intel; the bundled node decides which Macs the app runs on.
set -eu
cd -- "${0:A:h:h}"
runtime=$1 license=$2 bundle=$3
contents="$bundle/Contents"
service="$contents/Resources/service"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$service"
cp -p "$runtime" "$contents/Helpers/node"
cp "$license" "$contents/Resources/Node-LICENSE.txt"
cp desktop/Info.plist "$contents/"
cp desktop/AppIcon.icns desktop/agent.js "$contents/Resources/"
cp server.js "$service/"
cp -R backend native web "$service/"
/usr/bin/clang -fobjc-arc -O2 -mmacosx-version-min=12.0 -arch arm64 -arch x86_64 -framework Cocoa -framework WebKit desktop/main.m -o "$contents/MacOS/WeiBoRepost"
# Ad-hoc signature for the shell only: the bundled node keeps the Node.js project's own signature.
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --deep --strict "$bundle"
