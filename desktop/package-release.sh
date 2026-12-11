#!/bin/zsh
# Build the downloadable disk image: package-release.sh <output folder>
# Bundles the official Node.js 24 for Apple silicon and Intel as one universal binary.
set -eu
cd -- "${0:A:h:h}"
out=${1:A}
work=$(mktemp -d)
trap '/bin/rm -rf "$work"' EXIT
base=https://nodejs.org/dist/latest-v24.x
/usr/bin/curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o "$work/SHASUMS256.txt"
slices=()
for arch in arm64 x64; do
  name=$(/usr/bin/awk -v a="darwin-$arch.tar.gz" '$2 ~ a"$" {print $2}' "$work/SHASUMS256.txt")
  [[ -n "$name" ]] || { print -u2 "Node.js darwin-$arch not found"; exit 1; }
  /usr/bin/curl -fsSL --retry 3 "$base/$name" -o "$work/$name"
  (cd "$work" && /usr/bin/grep " $name\$" SHASUMS256.txt | /usr/bin/shasum -a 256 -c -)
  /usr/bin/tar -xzf "$work/$name" -C "$work"
  slices+=("$work/${name%.tar.gz}/bin/node")
done
/usr/bin/lipo -create "${slices[@]}" -output "$work/node"
license="${slices[1]:h:h}/LICENSE"
image="$work/image"
mkdir -p "$image"
desktop/build-app.sh "$work/node" "$license" "$image/WeiBoRepost.app"
/bin/ln -s /Applications "$image/Applications"
mkdir -p "$out"
/usr/bin/hdiutil create -quiet -ov -volname WeiBoRepost -srcfolder "$image" -fs HFS+ -format UDZO "$out/WeiBoRepost.dmg"
print "$out/WeiBoRepost.dmg"
