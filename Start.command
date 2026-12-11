#!/bin/zsh
# Installs WeiBoRepost as a background service (starts at login, restarts if it stops), then opens the workspace.
cd -- "${0:A:h}" || exit 1
desktop_app="$HOME/Applications/WeiBoRepost.app"
if [[ -x "$desktop_app/Contents/Helpers/node" && -f "$desktop_app/Contents/Resources/agent.js" ]]; then
  "$desktop_app/Contents/Helpers/node" "$desktop_app/Contents/Resources/agent.js" || exit 1
  if [[ "${1:-}" != --service-only ]]; then open http://127.0.0.1:8765; fi
  exit 0
fi
node_bin=$(command -v node) || { echo '请先安装 Node.js 18 或更新版本。'; read '?按回车退出'; exit 1; }
label=com.weiborepost.server
plist=~/Library/LaunchAgents/$label.plist
xml() { print -r -- "${1//&/&amp;}" }
mkdir -p logs ~/Library/LaunchAgents
cat > "$plist.tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$(xml "$node_bin")</string><string>server.js</string></array>
  <key>WorkingDirectory</key><string>$(xml "$PWD")</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$(xml "$PWD/logs/server.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$PWD/logs/server.log")</string>
</dict>
</plist>
EOF
if ! cmp -s "$plist.tmp" "$plist" || ! launchctl print "gui/$UID/$label" >/dev/null 2>&1; then
  mv "$plist.tmp" "$plist"
  launchctl bootout "gui/$UID/$label" 2>/dev/null
  launchctl bootstrap "gui/$UID" "$plist" || { echo '后台服务启动失败，详情见 logs/server.log'; read '?按回车退出'; exit 1; }
else
  rm -f "$plist.tmp"
fi
for attempt in {1..50}; do
  if curl --silent --fail http://127.0.0.1:8765/api/health | /usr/bin/grep -q 'WeiBoRepost'; then
    if [[ "${1:-}" != --service-only ]]; then open http://127.0.0.1:8765; fi
    exit 0
  fi
  sleep 0.2
done
echo '后台服务没有响应，详情见 logs/server.log'
read '?按回车退出'
exit 1
