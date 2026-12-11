# WeiBoRepost

English | [中文](README.md)

Follow X (Twitter) and Instagram accounts on your Mac, collect their new posts in a local inbox, and repost them to Weibo in one click — photos and videos included. All reading and posting goes through the accounts you are already signed in to in Safari, and all data stays on your Mac.

- Checks the accounts you follow on a schedule. When your iPhone gets a new-post notification from X or Instagram, it can check that one account right away.
- Downloads each new post's text, photos and videos locally. TikTok links are fetched as the original, watermark-free upload.
- Reposts go into a background send queue that keeps going after you close the page; results arrive as macOS notifications.
- The background service listens on `127.0.0.1` only and never uploads your data to a third-party server.

> The workspace interface is in Chinese, since its purpose is posting to Weibo.

## Contents

1. [Requirements](#1-requirements)
2. [Installation](#2-installation)
3. [First-time setup](#3-first-time-setup)
4. [Everyday use](#4-everyday-use)
5. [iPhone notification trigger (optional)](#5-iphone-notification-trigger-optional)
6. [Video downloads](#6-video-downloads)
7. [Reposting to Weibo](#7-reposting-to-weibo)
8. [Data and privacy](#8-data-and-privacy)
9. [Updating, stopping and uninstalling](#9-updating-stopping-and-uninstalling)
10. [Troubleshooting](#10-troubleshooting)
11. [Installation guide for AI agents](#11-installation-guide-for-ai-agents)
12. [Development and tests](#12-development-and-tests)

## 1. Requirements

| Item | Requirement | Used for |
| --- | --- | --- |
| Mac | Apple silicon or Intel, macOS 12 or later (the notification trigger needs macOS 15 or later) | Running the app |
| Safari | Built in | Reading X / Instagram, posting to Weibo |
| Accounts | Signed in to X, Instagram and Weibo in Safari | Reading and posting |
| yt-dlp, ffmpeg (optional) | Install with [Homebrew](https://brew.sh): `brew install yt-dlp ffmpeg` | Downloading and converting videos; photo posts work without them |

The downloaded app brings its own runtime. Only building from source needs the Xcode Command Line Tools (`xcode-select --install`) and Node.js 18 or later from the **official installer** or nvm. Node.js from Homebrew links to Homebrew's own libraries and cannot be bundled into the app; point the `NODE_BINARY` environment variable at an official `node` binary instead.

## 2. Installation

### Option A: download the app (recommended)

1. Open the [latest release](https://github.com/woojooest/WeiBoRepost/releases/latest) and download **WeiBoRepost.dmg**.
2. Open the dmg and drag WeiBoRepost onto the Applications folder next to it.
3. Open WeiBoRepost from Applications. The first time, macOS says the developer cannot be verified (the app is not notarized through Apple's paid program): click Done, go to System Settings → Privacy & Security, click "Open Anyway" near the bottom and confirm with your login password. After that it opens normally.
4. On first open the app installs its background service (starts at login, restarts if it stops) and shows the workspace.

The app must be opened from Applications. Opened from inside the dmg or from Downloads, it asks you to move it to Applications first. Closing the window or quitting the app leaves the background service running as configured.

### Option B: build from source

```bash
git clone https://github.com/woojooest/WeiBoRepost.git
cd WeiBoRepost
./"Install Mac App.command"
```

You can also double-click `Install Mac App.command` in Finder. The script builds the app, installs it to `~/Applications/WeiBoRepost.app`, installs the background service and opens the app. It needs the Xcode Command Line Tools and Node.js described in section 1.

### Option C: browser version

To skip the desktop app, double-click `Start.command` in the project folder (requires Node.js 18+). It installs the background service and opens <http://127.0.0.1:8765>. Data is stored in the project's `data/` folder and the log in `logs/server.log`.

### Check that the service is running

```bash
curl -s http://127.0.0.1:8765/api/health
```

A reply of `{"ok":true,"service":"WeiBoRepost","version":"3",...}` means it is working (`version` is the app's build number).

## 3. First-time setup

These steps are needed once, and must be done by hand on the Mac:

1. **Let Safari run scripts from the app**: Safari → Settings → Advanced → tick "Show features for web developers"; then Safari → Settings → Developer → tick "Allow JavaScript from Apple Events".
2. **Allow control of Safari**: the first time the service checks accounts or sign-in status, macOS asks whether "node" may control Safari. Click OK. If you declined, enable it in System Settings → Privacy & Security → Automation.
3. **Sign in in Safari**: open x.com, instagram.com and weibo.com in Safari and sign in to each. The "登录状态" (sign-in status) panel at the top of the workspace shows whether each site is signed in and with which account; "重新检测" checks again immediately.
4. **Add accounts to follow**: under "关注账号" (followed accounts), add the X or Instagram accounts you want to follow, by username or profile link. For an X account you can give one hashtag to collect only posts that carry it; leave it empty to collect everything.

## 4. Everyday use

- **Scheduled checks**: by default all enabled accounts are checked every 120 minutes. Change the interval or pause it on the inbox home page. "立即轮询" checks all accounts now; "检查" on an account card checks only that one.
- **How pages are read**: the service opens its own Safari window, reads the profile and closes it, without touching your open tabs. It pauses a random 1–2 seconds between page actions, like a person browsing. The first check reads only the current page; later checks scroll back until they reach the last post seen.
- **X**: X translates foreign-language posts automatically; the service clicks "Show original" first so the author's own words are collected. Other people's posts reposted by the account are skipped; pinned posts are marked as pinned.
- **Instagram**: carousels are read in full through the post endpoint. Each check also reads current stories straight from the page data, without opening them, so you do not appear in the viewer list. Expired stories cannot be read again; story video links stop working after about 1–2 days and images after about 4, so download what you need early.
- **Inbox**: like an email inbox, it shows unread posts by default; switch to "全部" (all) to look back, 20 per page, filtered by platform or account. A red dot marks unread; click it to mark as read. Opening the original or reposting also marks it read.
- **Check history**: every check's results and errors are logged, and you can tell scheduled, manual and notification-triggered checks apart.

## 5. iPhone notification trigger (optional)

When enabled, a new-post notification on your iPhone makes the service check that one account immediately, instead of waiting for the next scheduled check.

**You need:**

1. a Mac on macOS 15 or later and an iPhone on iOS 18 or later, signed in to the same Apple Account;
2. on the Mac, System Settings → Notifications → turn on "Allow notifications from iPhone", and make sure X and Instagram are not switched off there;
3. on the iPhone, post notifications turned on in X and Instagram for the accounts you follow (X: the bell on their profile; Instagram: "Following" on their profile → Notifications → Posts);
4. "Mac 通知触发" (Mac notification trigger) turned on on the workspace home page. The status reads "正在接收 iPhone 转来的 X 和 Instagram 通知" when it is working.

**How it behaves:**

- The service reads the iPhone notifications that macOS stores, and needs no extra permission. It looks only at notifications from X and Instagram and never stores their text.
- A notification that names an enabled account (its @username, or the display name for X) checks only that account. Likes, comments, new followers, messages and calls are ignored.
- X post notifications show only the display name. Display names are recorded during regular checks; if a notification matches no known name, the X accounts whose names are not yet known are checked.
- The first check waits 10 seconds after the notification so the new post has time to appear. If no new post shows up, it checks again after 20 and then 40 seconds — three checks at most.
- Each notification is handled once, including across restarts. Notifications cleared on the phone cannot be read; the scheduled checks cover anything missed.

## 6. Video downloads

- Video posts on X and Instagram, and posts whose text contains a TikTok link, are marked as video posts. New videos download in the background; for older posts click "下载视频" (download video) on the card.
- TikTok videos are fetched first as the original upload without watermark (often 4K) through tiktokio.com, falling back to `yt-dlp` (up to 1080p). X and Instagram videos use `yt-dlp`.
- `ffmpeg` converts downloads to H.264 + AAC MP4 and creates a cover image. By default the short side is at most 1080; the "4K" switch under "视频缓存" (video cache) keeps the original resolution.
- "视频缓存" shows the space used by local videos; "一键清理" deletes all downloaded videos (not while a download or post is in progress).
- `YTDLP_BIN`, `FFMPEG_BIN` and `FFPROBE_BIN` set program paths. Source files are limited to 200 MB (1 GB for tiktokio originals), converted files to 300 MB.

## 7. Reposting to Weibo

- Each post has two repost buttons: "转发" adds it to the send queue with the default text; "编辑转发" opens an editor first (up to 2,000 characters).
- The default text is the original text, the source (for example "来源：X @example_creator") and the link to the original. Photo posts carry up to 18 images; video posts publish the downloaded video. If media is missing or fails to upload, the post is stopped rather than sent as text only.
- The send queue works through posts one by one in the background and keeps going after you close the page; queued posts can be cancelled. Each result arrives as a macOS notification.
- The Weibo account signed in when a post is queued is recorded; if Safari is signed in to a different account at send time, sending stops instead of posting to the wrong account.
- Posting happens in a fully hidden Safari window, so no page pops up while sending.
- If Weibo gives no clear result, the service checks your Weibo profile within about 3 minutes. If the post still cannot be found it is marked unconfirmed and you choose "已发出" (sent) or "重试" (retry); it is never resent automatically.
- The Weibo post history can be filtered by all, sent and failed. Failed posts work like drafts and can be resent; once sent, the earlier failed records are removed.

## 8. Data and privacy

| Content | Desktop app | Browser version |
| --- | --- | --- |
| Settings, posts, history | `~/Library/Application Support/WeiBoRepost/data/state.json` | `data/state.json` |
| Videos | `…/data/videos/` | `data/videos/` |
| Original images and multi-video archives | `…/data/archive/` | `data/archive/` |
| Log | `~/Library/Application Support/WeiBoRepost/logs/server.log` | `logs/server.log` |

- Sign-in sessions, cookies and Weibo's anti-forgery token are used only inside Safari. They are never written to disk or sent to any third party.
- The service listens on `127.0.0.1:8765` only and cannot be reached from your network or the internet.
- The only outbound requests are: the X / Instagram / Weibo pages Safari opens, the platforms' media CDNs, expanding X's t.co short links, and tiktokio.com (TikTok originals).
- `data/` and `logs/` are in `.gitignore` and are never committed.

## 9. Updating, stopping and uninstalling

**Update**: download the new WeiBoRepost.dmg, drag the app into Applications to replace the old one, and open it once. The app switches the background service to the new version by itself; your data is kept. For a source install, pull the latest code and run the installer again:

```bash
git pull
./"Install Mac App.command"
```

**Stop the background service** (data is kept):

```bash
launchctl bootout gui/$UID/com.weiborepost.server
```

Opening the app starts it again.

**Uninstall**:

```bash
launchctl bootout gui/$UID/com.weiborepost.server
rm ~/Library/LaunchAgents/com.weiborepost.server.plist
rm -rf /Applications/WeiBoRepost.app ~/Applications/WeiBoRepost.app
```

To remove the data too, delete `~/Library/Application Support/WeiBoRepost`. This permanently deletes every collected post and the posting history.

## 10. Troubleshooting

| Message or symptom | What to do |
| --- | --- |
| First open says the developer cannot be verified, or the app is damaged | System Settings → Privacy & Security → click "Open Anyway" near the bottom |
| The app says "请先把 WeiBoRepost 拖到「应用程序」文件夹" (move it to Applications first) | Drag the app from the dmg or Downloads into Applications and open it from there |
| "Safari 尚未允许网页读取" (Safari does not allow page reading yet) | Do step 1 of section 3 |
| "macOS 未允许控制 Safari" (macOS does not allow controlling Safari) | System Settings → Privacy & Security → Automation: allow node to control Safari |
| "X 未登录" / "Instagram 未登录" (not signed in) | Sign in to that site in Safari, then click "重新检测" |
| "页面等了很久仍没有加载出帖子" (no posts loaded after a long wait) | A slow network gets one automatic reload; a redesign of X or Instagram also causes this — please open an issue |
| Video download says yt-dlp / ffmpeg is not installed | `brew install yt-dlp ffmpeg` |
| Installer asks for NODE_BINARY | Install the official Node.js from nodejs.org, or run `NODE_BINARY=/path/to/node ./"Install Mac App.command"` |
| Notification trigger says no iPhone notifications have arrived | Turn on iPhone notification forwarding as in section 5 |
| Service does not respond | Check `~/Library/Application Support/WeiBoRepost/logs/server.log` |

## 11. Installation guide for AI agents

Run in order and check each result before continuing:

```bash
# 1. Check the system
sw_vers -productVersion        # must be 12 or later
which yt-dlp ffmpeg ffprobe    # if missing and Homebrew is installed: brew install yt-dlp ffmpeg (optional, video only)

# 2. Download and install the app (files downloaded with curl do not trigger the "cannot verify developer" prompt)
curl -fL -o /tmp/WeiBoRepost.dmg https://github.com/woojooest/WeiBoRepost/releases/latest/download/WeiBoRepost.dmg
hdiutil attach -nobrowse -quiet -mountpoint /tmp/WeiBoRepost-dmg /tmp/WeiBoRepost.dmg
ditto /tmp/WeiBoRepost-dmg/WeiBoRepost.app /Applications/WeiBoRepost.app   # without write access use ~/Applications/
hdiutil detach -quiet /tmp/WeiBoRepost-dmg
open /Applications/WeiBoRepost.app   # installs the background service on first open

# 3. Verify the service (a few seconds after opening)
curl -s http://127.0.0.1:8765/api/health   # expect "ok":true
```

To install from source instead, see option B in section 2 (needs the Xcode Command Line Tools and official Node.js 18+).

**Steps only the user can do** (an agent cannot do these; tell the user clearly):

1. Safari → Settings → Advanced → Show features for web developers; Safari → Settings → Developer → Allow JavaScript from Apple Events;
2. allow "node" to control Safari in the system prompt on first use;
3. sign in to x.com, instagram.com and weibo.com in Safari;
4. add the accounts to follow in the workspace;
5. (optional) turn on iPhone notification forwarding as in section 5, and "Mac 通知触发" in the workspace.

**Local API** (listens on 127.0.0.1:8765 only):

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Service status and version |
| `GET /api/state` | Settings, accounts, history |
| `POST /api/logins` `{"force":true}` | Re-check sign-in status for the three sites |
| `POST /api/poll` `{}` | Check all accounts now; `{"account":"x:username"}` checks one |

## 12. Development and tests

```bash
npm test     # accounts and hashtags, incremental paging, media, Weibo send queue, archive, notification matching
npm start    # run the service in the foreground (http://127.0.0.1:8765)
```

No npm dependencies are needed. Every push and pull request runs `npm test` on GitHub Actions (macOS).

| Path | Contents |
| --- | --- |
| `server.js` | Background service entry: HTTP API, scheduling, Safari command queue |
| `backend/` | Weibo posting, videos, archive, iPhone notification reading |
| `web/` | Workspace interface, profile reader script, polling logic |
| `native/` | AppleScript that drives Safari, and in-page tasks |
| `desktop/` | macOS desktop app shell, build script, installer and release packaging |
| `tests/` | Automated tests |

**Publishing a release**: raise `CFBundleShortVersionString` (for example `1.3.0`) and `CFBundleVersion` (the integer, plus one) in `desktop/Info.plist`, commit, then push a matching tag:

```bash
git tag v1.3.0
git push origin v1.3.0
```

GitHub Actions runs the tests, checks that the tag matches the app version, packages the app with `desktop/package-release.sh` (bundling the official Node.js 24 for Apple silicon and Intel) and publishes WeiBoRepost.dmg to Releases. Run `desktop/package-release.sh dist` to package locally.

Interface fonts: LXGW WenKai Screen and Kalam, both under the SIL Open Font License; see `web/fonts/`.
