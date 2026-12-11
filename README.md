# WeiBoRepost

[English](README.en.md) | 中文

在 Mac 上关注 X（Twitter）和 Instagram 账号的新帖，收进本地「动态收件箱」，一键转发到微博（图文、视频都支持）。所有读取和发布都通过你自己 Safari 里已登录的账号完成，数据只存在本机。

- 定时检查关注的账号；iPhone 收到 X / Instagram 发帖通知时，也可以立刻只检查那一个账号
- 新帖的正文、图片和视频自动下载到本地；TikTok 链接会取无水印原片
- 转发进后台发送队列，网页关掉也会继续发，结果用 macOS 通知告诉你
- 后台服务只监听 `127.0.0.1`，不把数据上传到任何第三方服务器

## 目录

1. [运行要求](#1-运行要求)
2. [安装](#2-安装)
3. [首次设置](#3-首次设置)
4. [日常使用](#4-日常使用)
5. [iPhone 通知触发（可选）](#5-iphone-通知触发可选)
6. [视频下载](#6-视频下载)
7. [转发到微博](#7-转发到微博)
8. [数据与隐私](#8-数据与隐私)
9. [更新、停用与卸载](#9-更新停用与卸载)
10. [常见问题](#10-常见问题)
11. [给 AI Agent 的安装说明](#11-给-ai-agent-的安装说明)
12. [开发与测试](#12-开发与测试)

## 1. 运行要求

| 项目 | 要求 | 用途 |
| --- | --- | --- |
| macOS | 12 或更新（通知触发需要 macOS 15 或更新） | 运行 App |
| Safari | 系统自带 | 读取 X / Instagram、发布微博 |
| Xcode 命令行工具 | `xcode-select --install` | 编译桌面 App |
| Node.js | 18 或更新，**官方安装包**或 nvm 安装的版本 | App 内置的后台服务 |
| yt-dlp、ffmpeg | `brew install yt-dlp ffmpeg` | 下载和转换视频（不装也能转发图文） |
| 账号 | 在 Safari 中登录 X、Instagram、微博 | 读取和发布 |

> Homebrew 安装的 Node.js 依赖 Homebrew 自己的库，无法打包进 App。请从 <https://nodejs.org> 下载 macOS 安装包，或用 nvm 安装；也可以用环境变量 `NODE_BINARY` 指定一个官方 `node`。

## 2. 安装

### 方式 A：桌面 App（推荐）

```bash
git clone https://github.com/woojooest/WeiBoRepost.git
cd WeiBoRepost
./"Install Mac App.command"
```

也可以在访达里双击 `Install Mac App.command`。脚本会：

1. 编译 App 并安装到 `~/Applications/WeiBoRepost.app`；
2. 安装后台服务（登录后自动启动，意外退出自动重启）；
3. 打开 App。

之后用 Spotlight 搜索 WeiBoRepost 打开。关掉窗口或退出 App 后，后台服务仍按设置继续检查和发送。

确认服务已在运行：

```bash
curl -s http://127.0.0.1:8765/api/health
```

返回 `{"ok":true,"service":"WeiBoRepost",...}` 即正常。

### 方式 B：网页版

不想编译 App 时，在项目目录双击 `Start.command`（需要已安装 Node.js 18+）。它把服务装成后台服务并打开 <http://127.0.0.1:8765>。数据存放在项目内的 `data/`，日志在 `logs/server.log`。

## 3. 首次设置

以下几步只需要做一次，都要在 Mac 上手动完成：

1. **允许 Safari 运行来自 App 的脚本**：Safari → 设置 → 高级 → 勾选「显示网页开发者功能」；再到 Safari → 设置 → 开发者，勾选「允许来自 Apple 事件的 JavaScript」。
2. **允许控制 Safari**：第一次检查或检测登录状态时，macOS 会询问是否允许「node」控制 Safari，点「好」。如果点了「不允许」，到 系统设置 → 隐私与安全性 → 自动化 里打开。
3. **在 Safari 登录账号**：在 Safari 打开 x.com、instagram.com、weibo.com 分别登录。工作台顶部的「登录状态」会显示三个网站是否已登录、登录的是哪个账号，点「重新检测」立即重查。
4. **添加关注账号**：在「关注账号」里添加要关注的 X 或 Instagram 账号（填用户名或主页链接）。X 账号可以填一个话题标签，只收集带这个标签的帖子；留空则收集全部。

## 4. 日常使用

- **自动检查**：默认每 120 分钟检查一次全部已启用的账号，可在收件箱首页修改间隔或暂停。点「立即轮询」马上检查全部账号；点账号卡片上的「检查」只查这一个。
- **读取方式**：服务在 Safari 新开一个独立窗口读主页，读完就关，不动你已经打开的标签页。翻页、换页之间随机停 1–2 秒，节奏接近真人浏览。第一次检查只读当前页面，以后每次往回翻到上次读到的位置为止。
- **X**：网页会自动翻译外语帖子，服务会先点「显示原文」，收录的是作者原文。别人的帖子被转发到这个账号时不收录；置顶帖会标「置顶」。
- **Instagram**：轮播通过帖子接口取整组图片。每次检查还会读取当前的快拍（限时动态），直接读页面数据、不点「查看快拍」，对方的观看名单里不会出现你。快拍下线后就读不到了，视频地址约 1–2 天失效、图片约 4 天，需要的请尽早下载。
- **动态收件箱**：像邮箱一样默认只显示未读，可切到「全部」回看，每页 20 条，可按平台或账号筛选。红点表示未读，点一下标为已读；打开原帖或转发也会标为已读。
- **轮询记录**：每次检查的结果和失败原因都有记录，可以区分自动、手动、通知触发。

## 5. iPhone 通知触发（可选）

开启后，iPhone 收到关注的人的发帖通知时，服务会马上检查那一个账号，不用等定时检查。

**需要：**

1. Mac 为 macOS 15 或更新、iPhone 为 iOS 18 或更新，两台设备登录同一个 Apple 账号；
2. 在 Mac 的 系统设置 → 通知 中打开「允许来自 iPhone 的通知」，并确认 X、Instagram 没有被关掉；
3. 在 iPhone 的 X、Instagram 里对要关注的账号打开发帖通知（X：对方主页的铃铛；Instagram：对方主页「关注中」→ 通知 → 帖子）；
4. 在工作台收件箱首页打开「Mac 通知触发」。状态显示「正在接收 iPhone 转来的 X 和 Instagram 通知」即正常。

**规则：**

- 服务读取 macOS 保存的 iPhone 转发通知，不需要额外授权；只看 X 和 Instagram 两个 App 的通知，不保存通知正文。
- 一条通知提到哪个已启用的账号（@用户名，或 X 的显示名称），就只检查那一个账号；点赞、评论、新关注、私信、通话类通知直接忽略。
- X 的发帖通知只写显示名称。显示名称在每次正常检查时顺便记下；对不上任何已知名称时，会检查还没记下名称的 X 账号。
- 收到通知后先等 10 秒再打开页面；没看到新帖就隔 20 秒、40 秒各再查一次，最多三次。
- 每条通知只处理一次，重启后也不会重复；在手机上清掉的通知读不到，漏掉的由定时检查补上。

## 6. 视频下载

- X、Instagram 的视频帖，以及正文里带 TikTok 链接的帖子，会标为视频帖。新收录的视频在后台下载，旧帖子可点卡片上的「下载视频」。
- TikTok 先通过 tiktokio.com 取作者上传的无水印原片（常为 4K），失败时改用 `yt-dlp`（最高 1080p）；X、Instagram 视频用 `yt-dlp`。
- 下载后用 `ffmpeg` 转成 H.264 + AAC 的 MP4 并生成封面。默认短边最大 1080；打开「视频缓存」里的「4K」开关则保留原片分辨率。
- 「视频缓存」显示本地视频占用的空间，「一键清理」删除全部已下载视频（下载中或发布中时不能清理）。
- 可用 `YTDLP_BIN`、`FFMPEG_BIN`、`FFPROBE_BIN` 指定程序路径。源文件上限 200 MB（tiktokio 原片 1 GB），转换结果上限 300 MB。

## 7. 转发到微博

- 每条帖子有两种转发：「转发」用默认文案直接加入发送队列；「编辑转发」先展开转发框修改文字（最多 2000 字）。
- 默认文案是：原文、来源（例如「来源：X @example_creator」）、原帖链接。图文最多 18 张图；视频帖发布已下载的视频。媒体缺失或上传失败时不会降级成纯文字发布。
- 发送队列在后台逐条处理，网页关掉也会继续；排队中可以取消。每条发完都会弹 macOS 通知。
- 加入队列时会记下当时登录的微博账号；发送前如果 Safari 里换了账号就停止，不会发到别的账号。
- 服务在 Safari 里用一个完全隐藏的窗口发微博，发送时不会弹出页面。
- 微博没有返回明确结果时，会在约 3 分钟内到你的微博主页核对；仍找不到就标为「未确认」，由你选「已发出」或「重试」，不会自动重发。
- 「微博发布记录」可按全部、成功、失败筛选。失败的记录相当于草稿，可以「重新发送」；发出后旧的失败记录自动删除。

## 8. 数据与隐私

| 内容 | 桌面 App | 网页版 |
| --- | --- | --- |
| 设置、帖子、记录 | `~/Library/Application Support/WeiBoRepost/data/state.json` | `data/state.json` |
| 视频 | `…/data/videos/` | `data/videos/` |
| 原图和多视频归档 | `…/data/archive/` | `data/archive/` |
| 日志 | `~/Library/Application Support/WeiBoRepost/logs/server.log` | `logs/server.log` |

- 登录会话、cookie 和微博防伪凭据只在 Safari 内使用，不写入本地文件，也不发给任何第三方。
- 服务只监听 `127.0.0.1:8765`，局域网和外网都访问不到。
- 对外的网络请求只有：Safari 打开的 X / Instagram / 微博页面、下载媒体用的平台 CDN、展开 X 的 t.co 短链接、tiktokio.com（取 TikTok 原片）。
- `data/` 和 `logs/` 已写进 `.gitignore`，不会被提交。

## 9. 更新、停用与卸载

**更新**：拉取最新代码后重新运行安装脚本，原有数据会校验后保留。

```bash
git pull
./"Install Mac App.command"
```

**停用后台服务**（保留数据）：

```bash
launchctl bootout gui/$UID/com.weiborepost.server
```

**卸载**：

```bash
launchctl bootout gui/$UID/com.weiborepost.server
rm ~/Library/LaunchAgents/com.weiborepost.server.plist
rm -rf ~/Applications/WeiBoRepost.app
```

如果连数据一起删除，再删掉 `~/Library/Application Support/WeiBoRepost`（会删除所有收录的帖子和发布记录，无法恢复）。

## 10. 常见问题

| 现象 | 处理 |
| --- | --- |
| 「Safari 尚未允许网页读取」 | 完成第 3 节第 1 步 |
| 「macOS 未允许控制 Safari」 | 系统设置 → 隐私与安全性 → 自动化，允许 node 控制 Safari |
| 「X 未登录」「Instagram 未登录」 | 在 Safari 打开对应网站登录，再点「重新检测」 |
| 「页面等了很久仍没有加载出帖子」 | 网络慢时会自动刷新一次再读；X 或 Instagram 网页改版也会导致这个问题，请提 Issue |
| 视频下载提示未安装 yt-dlp / ffmpeg | `brew install yt-dlp ffmpeg` |
| 安装脚本要求指定 NODE_BINARY | 从 nodejs.org 安装官方 Node.js，或运行 `NODE_BINARY=/path/to/node ./"Install Mac App.command"` |
| 通知触发显示「还没有收到 iPhone 转来的通知」 | 按第 5 节打开 iPhone 通知转发 |
| 服务没有响应 | 查看 `~/Library/Application Support/WeiBoRepost/logs/server.log` |

## 11. 给 AI Agent 的安装说明

按顺序执行，每一步确认结果后再进行下一步：

```bash
# 1. 检查前置条件
sw_vers -productVersion        # 需要 12 或更高
xcode-select -p                # 失败则运行 xcode-select --install，等用户完成安装
node -v                        # 需要 v18 或更高；不能是 Homebrew 版本（安装脚本会拒绝）
which yt-dlp ffmpeg ffprobe    # 缺少则 brew install yt-dlp ffmpeg

# 2. 获取代码并安装桌面 App
git clone https://github.com/woojooest/WeiBoRepost.git
cd WeiBoRepost
./"Install Mac App.command"    # 结束时会打开 App

# 3. 验证服务
curl -s http://127.0.0.1:8765/api/health   # 期望包含 "ok":true
```

**必须由用户本人完成的步骤**（Agent 无法代劳，要明确告诉用户）：

1. Safari → 设置 → 高级 → 显示网页开发者功能；Safari → 设置 → 开发者 → 允许来自 Apple 事件的 JavaScript；
2. 第一次读取时，在系统弹窗中允许「node」控制 Safari；
3. 在 Safari 登录 x.com、instagram.com、weibo.com；
4. 在工作台添加关注账号；
5. （可选）按第 5 节开启 iPhone 通知转发，并在工作台打开「Mac 通知触发」。

**本地接口**（只监听 127.0.0.1:8765）：

| 接口 | 作用 |
| --- | --- |
| `GET /api/health` | 服务状态 |
| `GET /api/state` | 设置、账号、记录 |
| `POST /api/logins` `{"force":true}` | 重新检测三个网站的登录状态 |
| `POST /api/poll` `{}` | 立即检查全部账号；`{"account":"x:用户名"}` 只查一个 |

## 12. 开发与测试

```bash
npm test     # 账号与标签、增量翻页、媒体处理、微博发送队列、本地归档、通知识别
npm start    # 在前台运行服务（http://127.0.0.1:8765）
```

不需要安装任何 npm 依赖。每次推送和合并请求都会在 GitHub Actions（macOS）上自动运行 `npm test`。

| 目录 | 内容 |
| --- | --- |
| `server.js` | 后台服务入口：HTTP 接口、调度、Safari 操作队列 |
| `backend/` | 微博发布、视频、归档、iPhone 通知读取 |
| `web/` | 工作台界面、主页读取脚本、轮询逻辑 |
| `native/` | 控制 Safari 的 AppleScript 和页内任务 |
| `desktop/` | macOS 桌面 App 外壳和安装程序 |
| `tests/` | 自动测试 |

界面字体：霞鹜文楷屏幕阅读版（LXGW WenKai Screen）与 Kalam，均为 SIL OFL 授权，见 `web/fonts/`。
