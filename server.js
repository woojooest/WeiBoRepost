'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFile} = require('node:child_process');
const Monitor = require('./web/model');
const {createWeibo} = require('./backend/weibo');
const {createVideos} = require('./backend/videos');
const {createNotifications} = require('./backend/notifications');
const {match} = require('./backend/notification-store');
const waits = require('./backend/notification-queue');
const {createArchive, localFile} = require('./backend/archive');
const Media = require('./web/media');
const pageTasks = require('./native/page-tasks');

const root = __dirname;
const port = Number(process.env.PORT || 8765);
const dataDir = path.resolve(process.env.WEIBOREPOST_DATA_DIR || path.join(root, 'data'));
const dataFile = path.resolve(process.env.WEIBOREPOST_STATE || path.join(dataDir, 'state.json'));
const context = vm.createContext({Monitor, URL, setTimeout});
vm.runInContext(fs.readFileSync(path.join(root, 'web/poller.js'), 'utf8'), context);

let state = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : Monitor.seed();
if (state.version !== 1 || !Array.isArray(state.accounts) || !Array.isArray(state.posts) || !Array.isArray(state.runs)) throw Error('本地数据格式无法识别');
let running = false, progress = '', revision = 0;
const windows = new Map();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function persist() {
  fs.mkdirSync(path.dirname(dataFile), {recursive:true});
  fs.writeFileSync(dataFile + '.tmp', JSON.stringify(state, null, 2), {mode:0o600});
  fs.renameSync(dataFile + '.tmp', dataFile);
  revision++;
}

// Restarting the service starts a fresh interval; it never opens Safari on startup.
state.next = Date.now() + state.interval * 60000;
state.publications ??= [];
state.logins ??= {};
state.video4k ??= false;
state.notifications ??= false;
state.notificationQueue ??= {};
state.notificationCursor ??= {};
if (state.notifications && !state.notificationsSince) state.notificationsSince = Date.now();
delete state.notificationEvents;
const instance = crypto.randomUUID();
// A restart interrupts submission or the check afterwards; the user settles those with 已发出 or 重试.
// Posts still being prepared were never submitted, so they simply go back in the queue.
const unsettled = '服务重启时这条还没有结果，可能没有发出，也可能已经发出。确认已发出就点「已发出」，没有就点「重试」。';
for (const p of state.publications) {
  if (['submitting', 'unknown', 'checking'].includes(p.status) || (p.status === 'failed' && /^(未收到微博的明确回执|微博接受了请求，但没有返回帖子编号)/.test(p.message))) { p.status = 'unconfirmed'; p.message = unsettled; }
  if (p.status === 'preparing') Object.assign(p, {status:'queued', message:'排队等待发送', pictures:[], video:null});
  if (!p.account && p.postKey) { const i = p.postKey.indexOf('/'); p.account = p.postKey.slice(0, i); p.postId = p.postKey.slice(i + 1); }
}
// Failed attempts of a post that has since gone out are no longer needed (same rule the send queue applies).
const sent = new Set(state.publications.filter(p => p.status === 'published').map(p => p.postKey));
state.publications = state.publications.filter(p => !(['failed', 'cancelled'].includes(p.status) && sent.has(p.postKey)));

function validURL(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || !['x.com', 'www.instagram.com', 'instagram.com'].includes(u.hostname) || u.username || u.password || u.port) throw Error('无效来源链接');
  return u;
}

// Every Safari command goes through one queue, so reading, reposting and video work never interleave mid-command.
let appleQueue = Promise.resolve();
function apple(op, args) {
  const run = () => new Promise((resolve, reject) => execFile('/usr/bin/osascript', [path.join(root, 'native/safari.applescript'), op, ...args], {timeout:35000, maxBuffer:4 * 1024 * 1024}, (err, out, stderr) => {
    if (!err) return resolve(out.trim());
    const detail = String(stderr || err.message);
    if (detail.includes('-1743')) return reject(Error('macOS 未允许控制 Safari。请在系统设置 → 隐私与安全性 → 自动化中允许启动服务的终端访问 Safari。'));
    if (/javascript|Apple 事件/i.test(detail)) return reject(Error('Safari 尚未允许网页读取。请在 Safari → 设置 → 开发者中启用「允许来自 Apple 事件的 JavaScript」。'));
    reject(Error(detail.replace(/^.*execution error: /s, '').replace(/ \(-?\d+\)\s*$/, '').slice(0, 480)));
  }));
  const next = appleQueue.then(run, run);
  appleQueue = next.catch(() => {});
  return next;
}

// Runs one of native/page-tasks.js in a Safari window and waits for its promise to settle.
async function pageTask(windowId, host, name, arg) {
  const id = crypto.randomUUID(), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'weiborepost-task-')), file = path.join(folder, 'task.js');
  const call = '(' + pageTasks[name].toString() + ')(' + (arg === undefined ? '' : JSON.stringify(arg)) + ')';
  const slot = `window.__weiborepostTasks[${JSON.stringify(id)}]`;
  try {
    fs.writeFileSync(file, `(()=>{window.__weiborepostTasks=window.__weiborepostTasks||{};${slot}={pending:true};${call}.then(value=>${slot}={value},e=>${slot}={error:String(e.message||e)});return 'started';})()`, {mode:0o600});
    await apple('runfile', [String(windowId), host, file]);
  } finally { fs.rmSync(folder, {recursive:true, force:true}); }
  for (let i = 0; i < 60; i++) {
    await wait(500);
    const r = JSON.parse(await apple('run', [String(windowId), host, `JSON.stringify(window.__weiborepostTasks?.[${JSON.stringify(id)}]||{pending:true})`]));
    if (r.pending) continue;
    if (r.error) throw Error(r.error);
    return r.value;
  }
  throw Error('Safari 页面任务超时');
}

async function reader(op, args = {}) {
  if (op === 'open') {
    const u = validURL(args.url), id = Number(await apple('open', [u.href]));
    if (!Number.isInteger(id) || id <= 0) throw Error('无法创建 Safari 读取窗口');
    windows.set(id, u.hostname); return id;
  }
  const host = windows.get(args.window);
  if (!host) throw Error('读取窗口已关闭');
  const base = [String(args.window), host];
  if (op === 'close') { try { return await apple('close', base); } finally { windows.delete(args.window); } }
  if (op === 'navigate') {
    const u = validURL(args.url);
    if (u.hostname !== host) throw Error('来源地址不匹配');
    return apple('navigate', [...base, u.href]);
  }
  if (op === 'igmedia') return pageTask(args.window, host, 'instagramMedia', args.shortcode);
  if (op === 'igstories') return pageTask(args.window, host, 'instagramStories', args.handle);
  if (!['read', 'scroll'].includes(op)) throw Error('未知读取操作');
  // Scroll past the last rendered post: X posts are often taller than a screen, so a fixed step barely moves.
  const scroll = "(()=>{const last=[...document.querySelectorAll('article')].pop();const by=last?last.getBoundingClientRect().bottom-innerHeight*0.3:0;window.scrollBy(0,Math.max(by,innerHeight*0.82,480));return 'ok';})()";
  const code = op === 'read' ? fs.readFileSync(path.join(root, 'web/reader.js'), 'utf8') : scroll;
  const raw = await apple('run', [...base, code]);
  return op === 'read' && host === 'x.com' ? expandLinks(raw) : raw;
}

// X pages show t.co short links only; the reader keeps those that name TikTok or a post, expanded here.
const shortLinks = new Map();
function expand(url) {
  if (!shortLinks.has(url)) shortLinks.set(url, fetch(url, {method:'HEAD', redirect:'manual', signal:AbortSignal.timeout(8000)})
    .then(r => { const to = r.headers.get('location'); return to && /^https:\/\//.test(to) ? to : url; }, () => { shortLinks.delete(url); return url; }));
  return shortLinks.get(url);
}
async function expandLinks(raw) {
  let page;
  try { page = JSON.parse(raw); } catch { return raw; }
  for (const item of page.items || []) {
    item.links = [...new Set(await Promise.all((item.links || []).map(u => /^https:\/\/t\.co\/\w+$/.test(u) ? expand(u) : u)))];
  }
  return JSON.stringify(page);
}

// `ids` checks only those accounts (even paused ones) and leaves the automatic schedule alone.
async function poll(kind, ids = null) {
  const targets = ids ? state.accounts.filter(a => ids.includes(a.id)) : state.accounts.filter(a => a.enabled);
  if (running || !targets.length) return;
  running = true;
  const run = {kind, time:Date.now(), results:[], added:0};
  try {
    for (const [i, account] of targets.entries()) {
      if (i) await wait(1000 + Math.random() * 1000);
      progress = '读取 @' + account.handle;
      const started = Date.now();
      let added = null;
      try {
        const result = await context.scanAccount(account, state, reader);
        const known = new Set(state.posts.filter(p => p.account === account.id).map(p => p.id));
        added = Monitor.merge(state, account, result.items);
        const posts = new Map(state.posts.filter(p => p.account === account.id).map(p => [p.id, p]));
        for (const item of result.items) {
          const post = posts.get(item.id);
          if (!post || !Monitor.accepts(account, item)) continue;
          if (!known.has(item.id) || post.archive && (post.archive.status !== 'ready' ||
              Media.normalize(post.assets).some(a => a.type === 'image' && !post.archive.files[Media.assetKey(a.url)]))) archive.enqueue(post);
        }
        // Only move the bookmark once the scan reached it, so the next run keeps looking for the gap.
        if (result.front.length && result.covered) account.frontier = result.front;
        account.last = Date.now(); account.error = result.warning;
        if (result.name) account.name = result.name;
        run.added += added;
        run.results.push({handle:account.handle, ok:!result.warning, message:(result.baseline ? '首次读取当前页面，' : '') + '检查 ' + result.items.length + ' 条' + (result.stories ? '（含 ' + result.stories + ' 条快拍）' : '') + '，新增 ' + added + ' 条' + (result.warning ? '。' + result.warning : '')});
      } catch (err) {
        account.error = err.message;
        run.results.push({handle:account.handle, ok:false, message:err.message});
      }
      waits.checked(queue, account.id, started, added, Date.now());
      persist();
    }
  } finally {
    state.runs.unshift(run); state.runs = state.runs.slice(0, 150);
    if (!ids) state.next = Date.now() + state.interval * 60000;
    running = false; progress = ''; persist();
  }
}

// Login status of the three platforms, as seen by the user's Safari.
const loginPages = {x:{url:'https://x.com/home', host:'x.com', task:'xViewer'}, ig:{url:'https://www.instagram.com/', host:'www.instagram.com', task:'instagramViewer'}};
let loginCheck = null;
async function checkPlatform(platform) {
  const page = loginPages[platform];
  let id;
  try {
    id = await reader('open', {url:page.url});
    await wait(2500);
    return await pageTask(id, page.host, page.task);
  } catch (e) {
    return {loggedIn:false, message:e.message};
  } finally {
    if (id) await reader('close', {window:id}).catch(() => {});
  }
}
function checkLogins(force) {
  if (loginCheck) return loginCheck;
  loginCheck = (async () => {
    const stale = p => force || !state.logins[p] || Date.now() - state.logins[p].checkedAt > 6 * 3600000;
    // Opening the workspace reuses recent results, so a page refresh never opens Safari windows.
    const [weiboStatus, x, ig] = await Promise.all([stale('weibo') ? weibo.status() : null, stale('x') ? checkPlatform('x') : null, stale('ig') ? checkPlatform('ig') : null]);
    if (weiboStatus) state.logins.weibo = {...weiboStatus, checkedAt:Date.now()};
    if (x) state.logins.x = {...x, checkedAt:Date.now()};
    if (ig) state.logins.ig = {...ig, checkedAt:Date.now()};
    persist();
    return state.logins;
  })().finally(() => { loginCheck = null; });
  return loginCheck;
}

// The inbox: a post is unread until it is marked read or handed to the send queue.
const holding = ['queued', 'preparing', 'submitting', 'checking', 'unconfirmed', 'published'];
function inbox() {
  const handled = new Set(state.publications.filter(r => holding.includes(r.status)).map(r => r.postKey));
  return p => !p.read && !handled.has(p.account + '/' + p.id);
}
function counts() {
  const unread = inbox(), byAccount = {};
  let total = 0, waiting = 0;
  for (const p of state.posts) {
    const c = byAccount[p.account] ??= {total:0, unread:0};
    c.total++; total++;
    if (unread(p)) { c.unread++; waiting++; }
  }
  return {total, unread:waiting, byAccount};
}
// Posts are paged through /api/feed; the rest of the state is small enough to send whole.
let cachedSummary, cachedRevision;
function envelope() {
  if (cachedRevision !== revision) {
    cachedRevision = revision;
    cachedSummary = stateSummary();
  }
  return {...cachedSummary, ...activity(), storage:{videoBytes:videos.usage()}};
}
function activity() { return {running, progress, revision, instance, notificationStatus:notifications.status()}; }
function stateSummary() {
  const urls = new Map(state.posts.map(p => [p.account + '/' + p.id, p.url]));
  return {state:{...state, posts:undefined, publications:state.publications.map(r => ({...r, source:urls.get(r.postKey) || ''}))},
    counts:counts()};
}
function feed(query) {
  const view = query.get('view') === 'all' ? 'all' : 'unread', account = query.get('account') || '', platform = query.get('platform') || '';
  const size = Math.min(Math.max(Number(query.get('size')) || 20, 1), 100), unread = inbox();
  const time = p => Date.parse(p.date) || p.found || 0;
  const list = state.posts.filter(p => (!account || p.account === account) && (!platform || p.account.startsWith(platform + ':')) && (view === 'all' || unread(p)))
    .sort((a, b) => time(b) - time(a));
  const pages = Math.max(1, Math.ceil(list.length / size)), page = Math.min(Math.max(Number(query.get('page')) || 1, 1), pages);
  return {view, total:list.length, page, pages, items:list.slice((page - 1) * size, page * size).map(p => ({...p, unread:unread(p)}))};
}
function markRead(input) {
  const read = input.read !== false, at = Date.now();
  const keys = new Set(Array.isArray(input.keys) ? input.keys.slice(0, 500) : []);
  let changed = 0;
  for (const p of state.posts) {
    const k = p.account + '/' + p.id;
    const hit = input.all === true ? (!input.account || p.account === input.account) && (!input.platform || p.account.startsWith(input.platform + ':')) : keys.has(k);
    if (!hit || !!p.read === read) continue;
    if (read) p.read = at; else delete p.read;
    changed++;
  }
  if (changed) persist();
  return changed;
}
function json(res, status, value) { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}); res.end(JSON.stringify(value)); }
async function body(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1024 * 1024) throw Object.assign(Error('请求过大'), {status:413});
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('请求格式有误');
  return value;
}
function update(input) {
  if (running) throw Object.assign(Error('轮询进行中，请结束后再修改设置'), {status:409});
  if (input.revision !== revision) throw Object.assign(Error('数据已更新，请重试'), {status:409});
  if (!Number.isInteger(input.interval) || input.interval < 1 || input.interval > 10080 || typeof input.auto !== 'boolean' || typeof input.video4k !== 'boolean' || !Array.isArray(input.accounts) || input.accounts.length > 100) throw Error('设置格式有误');
  const ids = new Set();
  const accounts = input.accounts.map(a => {
    const normalized = Monitor.normalize(a.platform, a.handle, a.tag);
    if (ids.has(normalized.id) || typeof a.enabled !== 'boolean') throw Error('账号重复或格式有误');
    ids.add(normalized.id);
    const old = state.accounts.find(v => v.id === normalized.id);
    return {...normalized, ...(old || {}), tag:normalized.tag, enabled:a.enabled, frontier:old?.tag === normalized.tag ? old.frontier : []};
  });
  if (input.interval !== state.interval || input.auto !== state.auto) state.next = Date.now() + input.interval * 60000;
  const retune = input.video4k !== state.video4k;
  state.accounts = accounts; state.interval = input.interval; state.auto = input.auto; state.video4k = input.video4k;
  if (retune) videos.retune();
  persist();
}

// Fresh signed Instagram video URLs come from the logged-in page, without exporting cookies.
async function resolveInstagramVideo(p) {
  // A story can only be read again while it is still up.
  if (p.story && !(p.endsAt > Date.now())) return [];
  const id = await reader('open', {url:p.story ? 'https://www.instagram.com/stories/' + p.author + '/' : p.url});
  try {
    await wait(1500);
    const media = p.story
      ? {assets:(await pageTask(id, 'www.instagram.com', 'instagramStories', p.author)).filter(v => 'story-' + v.pk === p.id).flatMap(v => v.assets)}
      : await pageTask(id, 'www.instagram.com', 'instagramMedia', p.id);
    return media.assets.filter(a => a.type === 'video').map(a => a.url);
  } finally { await reader('close', {window:id}).catch(() => {}); }
}
const videos = createVideos({state:() => state, persist, dataDir, resolveSource:resolveInstagramVideo});
// A send that finishes while the page is closed still reaches the user as a macOS notification.
// A post that was not sent goes back to the unread inbox.
function announce(r) {
  const post = state.posts.find(p => p.account + '/' + p.id === r.postKey);
  if (post && ['failed', 'cancelled'].includes(r.status)) { delete post.read; persist(); }
  if (r.status === 'cancelled') return;
  const title = {published:'已发到微博', unconfirmed:'微博发布结果未确认'}[r.status] || '微博没有发出';
  const text = r.status === 'published' ? r.text.split('\n')[0].slice(0, 80) : r.message.slice(0, 160);
  execFile('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) subtitle "WeiBoRepost"', '-e', 'end run', title, text], () => {});
}
const archiveDir = path.join(dataDir, 'archive');
const archive = createArchive({directory:archiveDir, videos, persist});
const queue = state.notificationQueue;
for (const [id, value] of Object.entries(queue)) if (typeof value !== 'object') { delete queue[id]; waits.notified(queue, id, value); }
const notifications = createNotifications({enabled:() => state.notifications,
  // Each notification is handled once, also across restarts: never at or before the platform's cursor.
  since:platform => Math.max(state.notificationsSince || 0, state.notificationCursor[platform] || 0),
  onNotification(n) {
    if (!state.notifications) return;
    state.notificationCursor[n.platform] = Math.max(state.notificationCursor[n.platform] || 0, n.time);
    const accounts = match(n, state.accounts.filter(a => a.enabled));
    for (const a of accounts) waits.notified(queue, a.id, n.time);
    if (accounts.length) state.notificationLast = {platform:n.platform, handles:accounts.map(a => a.handle), time:n.time};
    persist();
  }
});
const weibo = createWeibo({fetchImage:archive.readImage, apple, state:() => state, persist, videos, notify:announce});

const files = {'/':'index.html', '/index.html':'index.html', '/app.css':'app.css', '/ui.js':'ui.js', '/model.js':'model.js', '/media.js':'media.js'};
const types = {'.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.woff2':'font/woff2'};
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: https://*.cdninstagram.com https://*.fbcdn.net https://*.twimg.com; media-src 'self' https://*.cdninstagram.com https://*.fbcdn.net https://*.twimg.com; frame-ancestors 'none'; base-uri 'none'";

function serveMedia(req, res, file, type) {
  if (!fs.existsSync(file)) return json(res, 404, {error:'视频文件尚未准备好'});
  const size = fs.statSync(file).size, headers = {'Content-Type':type, 'Accept-Ranges':'bytes', 'Cache-Control':'private, max-age=3600', 'X-Content-Type-Options':'nosniff'};
  let start = 0, end = size - 1, status = 200;
  if (req.headers.range) {
    const m = req.headers.range.match(/^bytes=(\d+)-(\d*)$/);
    if (!m || Number(m[1]) >= size || m[2] && Number(m[2]) < Number(m[1])) { res.writeHead(416, {'Content-Range':'bytes */' + size}); res.end(); return; }
    start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : end; status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1); res.writeHead(status, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();
  const stream = fs.createReadStream(file, {start, end});
  stream.on('error', () => res.destroy()); stream.pipe(res); res.on('close', () => stream.destroy());
}

const server = http.createServer(async (req, res) => {
  try {
    const allowedHosts = ['127.0.0.1:' + port, 'localhost:' + port];
    if (!allowedHosts.includes(req.headers.host)) return json(res, 403, {error:'仅允许本机访问'});
    if (req.method === 'POST' && req.headers.origin && !allowedHosts.some(h => req.headers.origin === 'http://' + h)) return json(res, 403, {error:'来源不匹配'});
    if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return json(res, 415, {error:'仅支持 JSON 请求'});
    const url = new URL(req.url, 'http://127.0.0.1:' + port);
    const route = req.method + ' ' + url.pathname;
    if (route === 'GET /api/health') return json(res, 200, {ok:true, service:'WeiBoRepost', version:process.env.WEIBOREPOST_VERSION || '', running});
    if (route === 'GET /api/activity') return json(res, 200, activity());
    if (route === 'POST /api/notifications') {
      const {enabled} = await body(req);
      if (typeof enabled !== 'boolean') throw Error('通知设置无效');
      if (enabled && !state.notifications) state.notificationsSince = Date.now();
      state.notifications = enabled;
      if (!enabled) for (const id of Object.keys(queue)) delete queue[id];
      persist(); notifications.sync();
      return json(res, 200, envelope());
    }
    if (route === 'GET /api/state') return json(res, 200, envelope());
    if (route === 'POST /api/state') { update(await body(req)); return json(res, 200, envelope()); }
    if (route === 'POST /api/logins') { const input = await body(req); return json(res, 200, await checkLogins(input.force === true)); }
    if (route === 'GET /api/feed') return json(res, 200, feed(url.searchParams));
    if (route === 'POST /api/posts/read') { markRead(await body(req)); return json(res, 200, envelope()); }
    if (route === 'GET /api/weibo/preview') return json(res, 200, weibo.preview(url.searchParams.get('account'), url.searchParams.get('id')));
    if (route === 'POST /api/weibo/queue') {
      const input = await body(req), record = weibo.queue(input.account, input.id, input.text);
      markRead({keys:[record.postKey]});
      return json(res, 202, {publication:record, ...envelope()});
    }
    const resolveRoute = req.method === 'POST' && url.pathname.match(/^\/api\/weibo\/publications\/([\w-]{36})$/);
    if (resolveRoute) {
      const input = await body(req);
      const record = input.action === 'cancel' ? weibo.cancel(resolveRoute[1]) : await weibo.resolve(resolveRoute[1], input.action);
      if (record.status === 'cancelled') announce(record);
      return json(res, 200, {publication:record, ...envelope()});
    }
    if (route === 'POST /api/videos/prepare') { const input = await body(req); return json(res, 202, videos.prepare(input.account, input.id)); }
    if (route === 'POST /api/videos/cleanup') {
      if (weibo.busy()) return json(res, 409, {error:'发送队列里还有微博没发完，发完后再清理'});
      return json(res, 200, {freed:videos.cleanup(), ...envelope()});
    }
    if (route === 'POST /api/poll') {
      const input = await body(req);
      if (running) return json(res, 409, {error:'轮询已在进行中'});
      if (input.account) {
        if (!state.accounts.some(a => a.id === input.account)) return json(res, 404, {error:'未找到这个账号'});
        void poll('单账号', [input.account]).catch(err => console.error(err)); return json(res, 202, envelope());
      }
      if (!state.accounts.some(a => a.enabled)) return json(res, 400, {error:'请先启用一个账号'});
      void poll('手动').catch(err => console.error(err)); return json(res, 202, envelope());
    }
    const mediaRoute = url.pathname.match(/^\/media\/videos\/([a-f0-9]{32})\/(video\.mp4|poster\.jpg)$/);
    if (['GET', 'HEAD'].includes(req.method) && mediaRoute) return serveMedia(req, res, videos.paths(mediaRoute[1])[mediaRoute[2] === 'video.mp4' ? 'video' : 'poster'], mediaRoute[2] === 'video.mp4' ? 'video/mp4' : 'image/jpeg');
    const archived = localFile.exec(url.pathname);
    if (['GET','HEAD'].includes(req.method) && archived) {
      const type = {jpg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', mp4:'video/mp4'}[path.extname(archived[1]).slice(1)];
      return serveMedia(req, res, path.join(archiveDir, archived[1]), type);
    }
    const fontRoute = url.pathname.match(/^\/fonts\/([\w.-]+\.(?:woff2|css))$/);
    const file = files[url.pathname] || (fontRoute && 'fonts/' + fontRoute[1]);
    if (req.method !== 'GET' || !file || !fs.existsSync(path.join(root, 'web', file))) return json(res, 404, {error:'未找到页面'});
    res.writeHead(200, {'Content-Type':types[path.extname(file)], 'Cache-Control':fontRoute ? 'public, max-age=31536000, immutable' : 'no-store', 'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':csp});
    res.end(fs.readFileSync(path.join(root, 'web', file)));
  } catch (err) { json(res, err.status || 400, {error:err.message}); }
});

let lastSignal = 0;
const timer = setInterval(() => {
  if (running) return;
  if (state.auto && state.accounts.some(a => a.enabled) && Date.now() >= state.next) {
    void poll('自动').catch(console.error);
  } else if (state.notifications && Date.now() - lastSignal >= 15000) {
    const waiting = state.accounts.filter(a => a.enabled && queue[a.id]).map(a => a.id);
    for (const id of Object.keys(queue)) if (!waiting.includes(id)) { delete queue[id]; persist(); }
    const ids = waits.due(queue, waiting, Date.now());
    if (!ids.length) return;
    lastSignal = Date.now();
    void poll('通知', ids).catch(console.error);
  }
}, 2000);
server.on('error', err => { console.error(err.code === 'EADDRINUSE' ? '端口 ' + port + ' 已被占用' : err); clearInterval(timer); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  persist();
  weibo.resume();
  console.log('WeiBoRepost 已启动：http://127.0.0.1:' + port);
  notifications.sync();
  for (const post of state.posts) if (post.archive?.status === 'pending') archive.enqueue(post);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { clearInterval(timer); notifications.close(); server.close(() => process.exit(0)); });
