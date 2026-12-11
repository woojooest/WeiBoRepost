#!/bin/zsh
# Build a self-contained service and move this user's existing installation across.
set -eu
cd -- "${0:A:h}"
app_dir="$HOME/Applications"
mkdir -p "$app_dir"
stage=$(mktemp -d "$app_dir/.weiborepost-install.XXXXXXXX")
trap 'if [[ ! -e "$stage/previous.app" ]]; then /bin/rm -rf "$stage"; fi' EXIT
bundle="$stage/WeiBoRepost.app"
contents="$bundle/Contents"
service="$contents/Resources/service"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$service"

# Homebrew node links to versioned libraries outside the bundle. Prefer an official standalone binary.
candidates=("${NODE_BINARY:-}" "${commands[node]:-}" "$HOME"/.nvm/versions/node/*/bin/node(Nom))
runtime=''
for candidate in "${candidates[@]}"; do
  [[ -x "$candidate" ]] || continue
  "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' || continue
  if /usr/bin/otool -L "$candidate" | /usr/bin/awk '/^[[:space:]]/ && $1 !~ /^\/(System\/Library|usr\/lib)\// {bad=1} END{exit bad}'; then
    runtime="$candidate"
    break
  fi
done
if [[ -z "$runtime" ]]; then
  print -u2 '请将 NODE_BINARY 指向 Node.js 官方 macOS 发行版中的 bin/node（18 或更高版本）。'
  exit 1
fi
cp -p "$runtime" "$contents/Helpers/node"
license="${NODE_LICENSE:-${runtime:A:h:h}/LICENSE}"
if [[ -f "$license" ]]; then cp "$license" "$contents/Resources/Node-LICENSE.txt"; else
  /usr/bin/curl -fsSL --max-time 30 "https://raw.githubusercontent.com/nodejs/node/$("$runtime" --version)/LICENSE" -o "$contents/Resources/Node-LICENSE.txt"
fi
cp desktop/Info.plist "$contents/"
cp desktop/AppIcon.icns desktop/agent.js "$contents/Resources/"
cp server.js "$service/"
cp -R backend native web "$service/"
/usr/bin/clang -fobjc-arc -O2 -mmacosx-version-min=12.0 -framework Cocoa -framework WebKit desktop/main.m -o "$contents/MacOS/WeiBoRepost"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --deep --strict "$bundle"
/usr/bin/python3 desktop/install.py "$stage" "$PWD"
print "已安装：$app_dir/WeiBoRepost.app"
/usr/bin/open "$app_dir/WeiBoRepost.app"
