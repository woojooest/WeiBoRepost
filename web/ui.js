'use strict';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const icon = name => '<svg class="i" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

/* ---------- 与本地服务通信 ---------- */
let s = null, revision = 0, running = false, progress = '', storage = {videoBytes:0};
let notificationStatus = 'off', instance = '', feedRequest = 0;
let tab = 'feed', platformFilter = 'all', who = '', editing = null;
// The inbox shows unread posts by default, one page at a time; the service does the filtering.
let pubFilter = 'all', view = 'unread', page = 1, feed = {items:[], total:0, page:1, pages:1}, counts = {total:0, unread:0, byAccount:{}};
const feedCache = new Map();
// Keep a preview in this tab's unread list until the user leaves the list.
const previewStorage = 'weiborepost.previewedPosts';
let previewed = new Set();
try { previewed = new Set(JSON.parse(sessionStorage.getItem(previewStorage) || '[]')); } catch {}
function rememberPreviews() {
  try { sessionStorage.setItem(previewStorage, JSON.stringify([...previewed])); } catch {}
}
let savingPreviews, listNavigation = 0;
function commitPreviews() {
  if (savingPreviews) return savingPreviews;
  if (!previewed.size) return Promise.resolve();
  const keys = [...previewed];
  savingPreviews = (async () => {
    for (let i = 0; i < keys.length; i += 500) {
      const batch = keys.slice(i, i + 500);
      accept(await request('/api/posts/read', {keys:batch}));
      for (const key of batch) previewed.delete(key);
      rememberPreviews();
    }
  })().finally(() => { savingPreviews = null; });
  return savingPreviews;
}
window.addEventListener('pagehide', () => {
  if (previewed.size) {
    const payload = new Blob([JSON.stringify({keys:[...previewed]})], {type:'application/json'});
    navigator.sendBeacon('/api/posts/read', payload);
  }
});
const seen = new Map(); // publication id → last status seen, to tell the user when a send finishes
let serviceError = '', fatal = false, loginChecking = false, toastTimer;

async function request(url, data) {
  const r = await fetch(url, data === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
  const result = await r.json();
  if (!r.ok) throw Error(result.error || '服务请求失败');
  return result;
}
function accept(result) {
  notificationStatus = result.notificationStatus; instance = result.instance;
  s = result.state; revision = result.revision; running = result.running; progress = result.progress;
  if (result.storage) storage = result.storage;
  if (result.counts) counts = result.counts;
}
function feedKey() { return [instance, revision, view, page, who, platformFilter].join('|'); }
async function loadFeed() {
  const token = ++feedRequest;
  const key = feedKey();
  const q = new URLSearchParams({view, page});
  if (who) q.set('account', who); else if (platformFilter !== 'all') q.set('platform', platformFilter);
  const result = await request('/api/feed?' + q);
  if (token !== feedRequest || tab !== 'feed') return false;
  feed = result; page = feed.page;
  if (key === feedKey()) {
    if (feedCache.size >= 20) feedCache.delete(feedCache.keys().next().value);
    feedCache.set(key, feed);
  }
  return true;
}
async function reloadFeed() { if (tab === 'feed') await loadFeed().catch(err => toast(err.message)); render(); }
const refresh = async () => accept(await request('/api/state'));
async function saveSettings() {
  try {
    accept(await request('/api/state', {accounts:s.accounts, interval:s.interval, auto:s.auto, video4k:s.video4k, revision}));
    serviceError = '';
  } catch (e) {
    await refresh().catch(() => {});
    toast('没有保存：' + e.message);
    throw e;
  } finally { render(); }
}

/* ---------- 小工具 ---------- */
const clock = v => v ? new Date(v).toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false}) : '尚未检查';
const pubdate = p => p.date ? (p.date.length === 10 ? p.date.slice(5).replace('-', '/') : clock(p.date)) : '时间待获取';
const size = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB';
const keyOf = p => p.account + '/' + p.id;
const postBy = key => feed.items.find(p => keyOf(p) === key);
const platformOf = p => p.account.split(':')[0];
const avatar = (platform, label) => '<span class="avatar ' + platform + ' sk">' + esc(label) + '<span class="mark">' + icon(platform) + '</span></span>';
const weiboAvatar = name => '<span class="avatar wb sk">' + esc((name || '微')[0]) + '</span>';
const chip = (text, cls = '') => '<span class="chip sk ' + cls + '">' + esc(text) + '</span>';
function tool({label, name, cls = '', attrs = '', href}) {
  const inner = '<span class="box sk">' + icon(name) + '</span>' + esc(label);
  if (href && !/^https:\/\//i.test(href)) return '';
  return href
    ? '<a class="tool ' + cls + '" href="' + esc(href) + '" target="_blank" rel="noopener" ' + attrs + '>' + inner + '</a>'
    : '<button type="button" class="tool ' + cls + '" ' + attrs + '>' + inner + '</button>';
}
function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text; $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3600);
}
// Publications are newest first; an active one blocks reposting, a failed one is only a hint.
const activePublication = p => (s.publications || []).find(v => v.postKey === keyOf(p) && ['queued', 'preparing', 'published', 'submitting', 'checking', 'unconfirmed'].includes(v.status));
const settleTools = r => [tool({label:'已发出', name:'check', attrs:'data-act="published" data-id="' + esc(r.id) + '"'}), tool({label:'重试', name:'refresh', cls:'weibo', attrs:'data-act="retry" data-id="' + esc(r.id) + '"'})];
const cancelTool = r => tool({label:'取消', name:'close', cls:'danger', attrs:'data-act="cancel" data-id="' + esc(r.id) + '"'});
const lastPublication = p => (s.publications || []).find(v => v.postKey === keyOf(p));

/* ---------- 页面外框：导航、状态区、提示 ---------- */
const views = {
  feed:['动态收件箱', '浏览已收集的原帖，按平台或账号筛选，一键转发到微博。'],
  accounts:['关注账号', '分别管理 X 和 Instagram 的关注列表与收集规则。'],
  runs:['轮询记录', '每一轮检查读了哪些账号、发现多少新帖、有没有出错。'],
  publications:['微博发布记录', '转发过的微博和发布结果。'],
};
function renderChrome() {
  const [title, description] = views[tab];
  $('title').textContent = $('crumb').textContent = title;
  $('description').textContent = description;
  document.title = title + ' · WeiBoRepost';
  document.querySelectorAll('nav button').forEach(b => {
    const on = b.dataset.view === tab;
    b.classList.toggle('on', on); b.classList.toggle('sk', on); b.classList.toggle('fill', on);
  });
  $('navcount').textContent = counts.unread || '';
  $('sideaccounts').innerHTML = ['x', 'ig'].flatMap(pl => s.accounts.filter(a => a.platform === pl)).map(a => {
    const unread = counts.byAccount[a.id]?.unread || 0;
    return '<button class="who ' + (who === a.id && tab === 'feed' ? 'on ' : '') + (a.enabled ? '' : 'off') + '" data-who="' + esc(a.id) + '">' + avatar(a.platform, a.handle[0]) + '<span>' + esc(a.handle) + '</span>' + (unread ? '<span class="count" aria-label="' + unread + ' 条未读">' + unread + '</span>' : '') + '</button>';
  }).join('');
  $('servicedot').classList.toggle('bad', !!serviceError);
  $('hosttext').textContent = serviceError ? '本地服务连接中断' : '本地服务 · Safari 读取器';

  const manual = $('manual');
  manual.disabled = running || fatal || !s.accounts.some(a => a.enabled);
  manual.querySelector('span').textContent = running ? '正在轮询…' : '立即轮询';
  $('add').hidden = !['feed', 'accounts'].includes(tab);

  const notes = [serviceError, ...s.accounts.filter(a => a.enabled && a.error).map(a => '@' + a.handle + '：' + a.error)].filter(Boolean);
  $('banner').hidden = !notes.length;
  $('bannertext').innerHTML = notes.map(n => '<p>' + esc(n) + '</p>').join('');

  renderLogins();
  const notificationLabels = {off:'已关闭', listening:'正在接收 iPhone 转来的 X 和 Instagram 通知', unavailable:'这台 Mac 还没有收到 iPhone 转来的通知，请在 iPhone 和 Mac 上打开 iPhone 通知', error:'暂时读不到通知，稍后自动重试', unsupported:'仅支持 macOS'};
  const heard = s.notificationLast;
  const lastSeen = s.notifications && heard ? ' · 最近识别 ' + Monitor.platforms[heard.platform] + ' ' + heard.handles.map(h => '@' + h).join('、') + ' ' + clock(heard.time) : '';
  $('notificationStatus').textContent = (notificationLabels[notificationStatus] || '已关闭') + lastSeen;
  $('notificationToggle').setAttribute('aria-checked', String(!!s.notifications));
  $('notificationToggle').disabled = fatal;
  $('toggle').setAttribute('aria-checked', String(s.auto));
  $('toggle').disabled = fatal;
  if (document.activeElement !== $('interval') && $('saveinterval').hidden) $('interval').value = s.interval;
  $('next').textContent = running ? progress || '正在检查…' : s.auto ? '下次检查 ' + clock(s.next) : '已暂停，可手动检查';
  $('storage').textContent = storage.videoBytes ? '本地视频文件 ' + size(storage.videoBytes) : '没有本地视频文件';
  $('cleanup').disabled = !storage.videoBytes;
  $('video4k').setAttribute('aria-checked', String(!!s.video4k));
  $('video4k').disabled = fatal;

  // Login state, polling and storage belong to the home page only, not to an account's own feed or other pages.
  const home = tab === 'feed' && !who;
  $('statusarea').hidden = $('metrics').hidden = !home;
  const last = s.runs[0];
  $('metrics').innerHTML = [['未读动态', counts.unread, ''], ['已收录动态', counts.total, 'r2'], ['上轮新收录', last ? last.added : '·', 'r3']]
    .map(([label, value, r]) => '<div class="metric sk fill ' + r + '"><span>' + label + '</span><strong>' + value + '</strong></div>').join('');
}
function renderLogins() {
  const logins = s.logins || {};
  const rows = [['weibo', '微博'], ['x', 'X'], ['ig', 'Instagram']];
  $('loginlist').innerHTML = rows.map(([key, label]) => {
    const v = logins[key];
    const badge = key === 'weibo' ? '<span class="avatar wb sk">' + icon('weibo') + '</span>' : '<span class="avatar ' + key + ' sk">' + icon(key) + '</span>';
    const state = loginChecking ? '<span class="state wait">检测中…</span>'
      : !v ? '<span class="state wait">尚未检测</span>'
      : v.loggedIn ? '<span class="state ok">' + icon('check') + '已登录</span>'
      : '<span class="state bad">' + icon('close') + '未登录</span>';
    const detail = v?.loggedIn ? (v.name ? '@' + v.name : '') : v?.message || '';
    return '<li title="' + esc(v?.message || '') + '">' + badge + '<span>' + label + '</span><span class="who-name">' + esc(detail) + '</span>' + state + '</li>';
  }).join('');
  $('checkLogins').disabled = loginChecking;
}

/* ---------- 动态卡片 ---------- */
const columns = n => n <= 1 ? 1 : n === 2 || n === 4 ? 2 : 3;
function thumbs(p, items, max = 9) {
  const key = keyOf(p);
  return '<div class="media photo-grid cols-' + columns(Math.min(max,items.length)) + '">' + items.slice(0, max).map((m, i) => {
    const src = m.type === 'image' ? m.url : m.poster;
    const label = m.type === 'video' ? '<span class="label">▷ ' + (m.url ? '播放视频' : '视频封面') + '</span>' : '';
    const more = i === max - 1 && items.length > max ? '<span class="more">+' + (items.length - max) + '</span>' : '';
    return '<button type="button" class="thumb sk" data-preview="' + esc(key) + '" data-slide="' + i + '" aria-label="预览第 ' + (i + 1) + ' 项">' +
      (src ? '<img src="' + esc(src) + '" alt="' + esc(m.alt || '帖子图片') + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : icon('mountain')) + label + more + '</button>';
  }).join('') + '</div>';
}
function mediaBlock(p) {
  const items = Media.forPost(p);
  if (Media.isVideo(p) && p.video?.status !== 'ready') {
    return (items.length ? thumbs(p, items) : '') + '<p class="media-note">' + esc(p.video?.message || '此帖包含视频，点「下载视频」后可以预览和转发。') + '</p>';
  }
  if (items.length) return thumbs(p, items);
  if (p.media === '文字') return '';
  return '<p class="media-note">' + (p.media === '外链' ? '媒体在外部链接中，请通过原帖查看。' : p.assetsCheckedAt ? '暂未取得可预览的媒体，重新轮询可刷新。' : '媒体预览待补齐，下次轮询会自动获取。') + '</p>';
}
function postCard(p) {
  const pl = platformOf(p), key = keyOf(p), record = activePublication(p), last = lastPublication(p);
  const account = s.accounts.find(a => a.id === p.account);
  const tools = [tool({label:'原帖', name:'open', href:p.url, attrs:'data-opened="' + esc(key) + '"'})];
  if (Media.forPost(p).length) tools.push(tool({label:'预览', name:'photo', attrs:'data-preview="' + esc(key) + '" data-slide="0"'}));
  if (Media.isVideo(p) && p.video?.status !== 'ready') {
    const busy = p.video?.status === 'downloading';
    tools.push(tool({label:busy ? '下载中' : p.video?.status === 'failed' ? '重新下载' : '下载视频', name:'download', cls:busy ? 'warn' : '', attrs:'data-video="' + esc(key) + '"' + (busy ? ' disabled' : '')}));
  }
  if (record?.status === 'published') {
    tools.push(tool({label:'看微博', name:'check', cls:'done', href:record.url}));
    if (Media.isVideo(p) && !record.video) tools.push(tool({label:'补发视频', name:'repost', cls:'weibo', attrs:'data-repost="' + esc(key) + '"'}));
  } else if (['queued', 'preparing'].includes(record?.status)) {
    tools.push(cancelTool(record));
  } else if (['submitting', 'checking'].includes(record?.status)) {
    tools.push(tool({label:record.status === 'checking' ? '核对中' : '发布中', name:'send', cls:'warn', attrs:'disabled'}));
  } else if (record?.status === 'unconfirmed') {
    tools.push(...settleTools(record));
  } else {
    tools.push(tool({label:'编辑转发', name:'edit', attrs:'data-repost="' + esc(key) + '" aria-expanded="' + (repost.key === key) + '"'}));
    tools.push(tool({label:'转发', name:'repost', cls:'weibo', attrs:'data-quick="' + esc(key) + '"'}));
  }
  const tags = (p.tags || []).filter(t => account?.tag && '#' + account.tag.toLowerCase() === t.toLowerCase());
  const left = p.story ? Math.ceil((p.endsAt - Date.now()) / 3600000) : 0;
  const chips = [chip(p.media || '动态'), p.story ? (left > 0 ? chip('还剩 ' + left + ' 小时', 'warn') : chip('已下线')) : '', ...tags.map(t => chip(t, 'tag')), p.pinned ? chip('置顶') : '', last?.status === 'failed' && !record ? chip('上次发布失败', 'bad') : '', record?.status === 'unconfirmed' ? chip('发布未确认', 'warn') : '',
    record?.status === 'queued' ? chip('排队发送中', 'warn') : '', record?.status === 'preparing' ? chip(record.message || '准备发送', 'warn') : ''].join('');
  // Like mail: a dot marks an unread post; clicking it marks the post read (or unread again).
  const dot = record ? '' : '<button type="button" class="readmark ' + (p.unread ? 'on' : '') + '" data-read="' + esc(key) + '" data-to="' + (p.unread ? '1' : '0') + '" title="' + (p.unread ? '标为已读' : '标为未读') + '" aria-label="' + (p.unread ? '标为已读' : '标为未读') + '"></button>';
  return '<article class="post sk' + (p.unread ? ' unread' : '') + '" data-key="' + esc(key) + '">' + (record?.status === 'published' ? '<div class="stamp">已发布<br>微博</div>' : '') +
    '<div class="head">' + avatar(pl, p.author[0]) + '<div><strong>@' + esc(p.author) + '</strong><small>' + Monitor.platforms[pl] + '</small></div><time>' + esc(pubdate(p)) + '</time>' + dot + '</div>' +
    '<p class="caption ' + (p.caption ? '' : 'hint') + '">' + esc(p.caption || p.alt || (p.story ? '快拍没有文字说明' : '原帖没有可读取的文字')) + '</p>' + mediaBlock(p) +
    (p.archive?.status === 'failed' ? '<p class="media-note">本地下载待重试 · ' + esc(p.archive.error) + '</p>' : '') +
    '<div class="foot">' + chips + '<div class="tools">' + tools.join('') + '</div></div></article>';
}
const empty = text => '<div class="empty sk">' + esc(text) + '</div>';

/* ---------- 四个页面 ---------- */
function feedView() {
  const selected = s.accounts.find(a => a.id === who);
  const seg = (items, attr, current) => '<div class="seg">' + items.map(([k, t]) => '<button ' + attr + '="' + k + '" class="' + (k === current ? 'on sk fill' : '') + '">' + t + '</button>').join('') + '</div>';
  const views = seg([['unread', '未读'], ['all', '全部']], 'data-vf', view);
  const platforms = who ? '' : seg([['all', '全部平台'], ['x', 'X'], ['ig', 'Instagram']], 'data-filter', platformFilter);
  const check = selected ? '<button class="btn small quiet sk" data-poll="' + esc(selected.id) + '"' + (running || fatal ? ' disabled' : '') + '>' + icon('refresh') + (running ? '检查中…' : '只检查这个账号') + '</button>' : '';
  const readAll = view === 'unread' && feed.total ? '<button class="btn small quiet sk" data-readall="1">' + icon('check') + '全部标为已读</button>' : '';
  const pager = feed.pages > 1 ? '<div class="pager"><button class="btn small quiet sk" data-page="' + (feed.page - 1) + '"' + (feed.page <= 1 ? ' disabled' : '') + '>上一页</button><span>第 ' + feed.page + ' / ' + feed.pages + ' 页</span><button class="btn small quiet sk" data-page="' + (feed.page + 1) + '"' + (feed.page >= feed.pages ? ' disabled' : '') + '>下一页</button></div>' : '';
  const none = view === 'unread' ? (counts.total ? '没有未读动态了。想回看可以切到「全部」。' : '还没有收录的动态。') : '当前筛选下还没有收录的动态。';
  return '<div class="bar"><h2>' + esc(selected ? '@' + selected.handle : '全部动态') + '<small>' + feed.total + '</small></h2>' + check + readAll + views + platforms + '</div>' +
    '<div class="cards">' + (feed.items.length ? feed.items.map(postCard).join('') : empty(feed.loading ? '正在读取动态…' : none)) + pager + '</div>';
}
function accountsView() {
  return ['x', 'ig'].map(pl => {
    const list = s.accounts.filter(a => a.platform === pl);
    return '<div class="bar"><h2>' + Monitor.platforms[pl] + '<small>' + list.length + '</small></h2></div><div class="cards">' + (list.map(a => {
      const tools = [
        tool({label:running ? '检查中' : '检查', name:'refresh', attrs:'data-poll="' + esc(a.id) + '"' + (running || fatal ? ' disabled' : '')}),
        tool({label:'编辑', name:'edit', attrs:'data-edit="' + esc(a.id) + '"'}),
        tool({label:a.enabled ? '暂停' : '恢复', name:a.enabled ? 'pause' : 'play', cls:a.enabled ? '' : 'warn', attrs:'data-enable="' + esc(a.id) + '"'}),
        tool({label:'移除', name:'trash', cls:'danger', attrs:'data-remove="' + esc(a.id) + '"'}),
      ];
      const count = counts.byAccount[a.id]?.total || 0;
      return '<article class="post sk"><div class="head">' + avatar(pl, a.handle[0]) + '<div><strong>@' + esc(a.handle) + '</strong><small>最近成功检查 · ' + clock(a.last) + '</small></div></div>' +
        (a.error ? '<p class="sub danger">' + esc(a.error) + '</p>' : '') +
        '<div class="foot spaced">' + chip(a.tag ? '#' + a.tag : '全部动态', 'tag') + chip(a.enabled ? '监控中' : '已暂停', a.enabled ? '' : 'warn') + chip(count + ' 条已收录') + '<div class="tools">' + tools.join('') + '</div></div></article>';
    }).join('') || empty('还没有添加 ' + Monitor.platforms[pl] + ' 账号。')) + '</div><div class="section-gap"></div>';
  }).join('');
}
function runsView() {
  return '<div class="cards">' + (s.runs.map(r => {
    const ok = r.results.every(v => v.ok);
    return '<article class="post sk"><div class="head"><span class="avatar sk ' + (ok ? 'x' : 'ig') + '">' + icon(ok ? 'check' : 'alert') + '</span><div><strong>' + esc(r.kind) + '轮询' + (r.trigger ? ' · ' + esc(Monitor.platforms[r.trigger.platform]) : '') + '</strong><small>新收录 ' + r.added + ' 条</small></div><time>' + clock(r.time) + '</time></div>' +
      '<div class="lines">' + r.results.map(v => '<p class="' + (v.ok ? '' : 'danger') + '">@' + esc(v.handle) + ' · ' + esc(v.message) + '</p>').join('') + '</div></article>';
  }).join('') || empty('还没有轮询记录。点「立即轮询」开始第一次检查。')) + '</div>';
}
function publicationsView() {
  const names = {queued:['排队中', 'warn'], preparing:['准备中', 'warn'], published:['已发布', 'tag'], submitting:['发布中', 'warn'], checking:['核对中', 'warn'], unconfirmed:['未确认', 'warn'], failed:['未发布', 'bad'], cancelled:['已取消', '']};
  const groups = {published:['published'], failed:['failed', 'cancelled']};
  const list = (s.publications || []).filter(r => pubFilter === 'all' || groups[pubFilter].includes(r.status));
  const filters = '<div class="seg">' + [['all', '全部'], ['published', '成功'], ['failed', '失败']].map(([k, t]) => '<button data-pf="' + k + '" class="' + (k === pubFilter ? 'on sk fill' : '') + '">' + t + '</button>').join('') + '</div>';
  const none = pubFilter === 'all' ? '还没有发布过微博。在动态卡片上点「转发」开始。' : pubFilter === 'failed' ? '没有发送失败的微博。' : '还没有发布成功的微博。';
  return '<div class="bar">' + filters + '</div><div class="cards">' + (list.map(r => {
    const [label, cls] = names[r.status] || [r.status, ''];
    const tools = [r.source ? tool({label:'原帖', name:'open', href:r.source}) : '', r.url ? tool({label:'看微博', name:'check', cls:'done', href:r.url}) : '',
      ...(r.status === 'unconfirmed' ? settleTools(r) : []), ['queued', 'preparing'].includes(r.status) ? cancelTool(r) : '',
      // Only the newest record of a post offers a resend, so one failure is not offered twice.
      ['failed', 'cancelled'].includes(r.status) && r.source && !(s.publications || []).some(v => v.postKey === r.postKey && v !== r && (v.createdAt > r.createdAt || !['failed', 'cancelled'].includes(v.status))) ? tool({label:'重新发送', name:'repost', cls:'weibo', attrs:'data-resend="' + esc(r.id) + '"'}) : ''].join('');
    return '<article class="post sk">' + (r.status === 'published' ? '<div class="stamp">已发布<br>微博</div>' : '') +
      '<div class="head">' + weiboAvatar(r.name) + '<div><strong>' + esc(r.name) + '</strong><small>' + (r.video ? '视频微博' : r.pictures?.length ? r.pictures.length + ' 张图片' : '文字微博') + '</small></div><time>' + clock(r.createdAt) + '</time></div>' +
      '<p class="caption">' + esc(r.text) + '</p>' + (r.status === 'published' ? '' : '<p class="sub ' + (r.status === 'failed' ? 'danger' : '') + '">' + esc(r.message) + '</p>') +
      '<div class="foot spaced">' + chip(label, cls) + '<div class="tools">' + tools + '</div></div></article>';
  }).join('') || empty(none)) + '</div>';
}
// Only the parts that changed are swapped in, so cards and their pictures stay put instead of the whole page flashing.
function patch(parent, next) {
  const keyOf = (n, i) => n.dataset.key ? 'k:' + n.dataset.key : n.tagName + '.' + n.className + '#' + i;
  const index = nodes => { const seen = {}; return nodes.map(n => { const base = keyOf(n, 0); seen[base] = (seen[base] || 0) + 1; return [n.dataset.key ? base : keyOf(n, seen[base]), n]; }); };
  const old = new Map(index([...parent.children]));
  let at = parent.firstElementChild;
  for (const [key, fresh] of index([...next.children])) {
    let node = old.get(key);
    if (node) {
      old.delete(key);
      if (node.outerHTML !== fresh.outerHTML) {
        if (!node.dataset.key && node.tagName === fresh.tagName && onlyElements(node) && onlyElements(fresh)) {
          for (const a of fresh.attributes) if (node.getAttribute(a.name) !== a.value) node.setAttribute(a.name, a.value);
          patch(node, fresh);
        } else { node.replaceWith(fresh); if (at === node) at = fresh; node = fresh; }
      }
    } else node = fresh;
    if (node !== at) parent.insertBefore(node, at); else at = at.nextElementSibling;
  }
  for (const n of old.values()) n.remove();
}
const onlyElements = n => n.children.length && [...n.childNodes].every(c => c.nodeType === 1 || !c.textContent.trim());
function renderArea() {
  document.body.append($('repost')); // keep the repost panel out of the comparison
  const next = document.createElement('div');
  next.innerHTML = ({feed:feedView, accounts:accountsView, runs:runsView, publications:publicationsView})[tab]();
  if ($('area').dataset.tab !== tab) { $('area').replaceChildren(...next.childNodes); $('area').dataset.tab = tab; }
  else patch($('area'), next);
  placeRepost();
}
function render() {
  if (!s) return;
  renderChrome();
  renderArea();
}

/* ---------- 转发气泡 ---------- */
const repost = {key:null, preview:null, generation:0, submitting:false};
function placeRepost() {
  const card = repost.key && $('area').querySelector('article[data-key="' + CSS.escape(repost.key) + '"]');
  if (!card) { $('repost').hidden = true; if (repost.key) document.body.append($('repost')); return; }
  card.append($('repost'));
  $('repost').hidden = false;
  requestAnimationFrame(() => {
    const button = card.querySelector('[data-repost]'), bubble = $('repost').getBoundingClientRect();
    if (!button) return;
    const b = button.querySelector('.box').getBoundingClientRect();
    $('repost').style.setProperty('--tip', Math.max(8, bubble.right - (b.left + b.width / 2) - 15) + 'px');
  });
}
function closeRepost() {
  if (repost.submitting) return;
  repost.generation++;
  repost.key = null; repost.preview = null;
  $('repost').hidden = true; document.body.append($('repost'));
  $('repostImages').replaceChildren();
  renderArea();
}
// The edit box only drafts the text; media is uploaded by the send queue in the background.
async function openRepost(key) {
  if (repost.submitting) return;
  if (repost.key === key) return closeRepost();
  const p = postBy(key);
  if (!p) return;
  const generation = ++repost.generation;
  repost.key = key; repost.preview = null;
  $('repostText').value = ''; $('repostCount').textContent = '';
  $('repostImages').replaceChildren(); $('repostAccount').innerHTML = '';
  $('repostMessage').textContent = '正在准备…';
  $('publishWeibo').disabled = true;
  const published = activePublication(p)?.status === 'published';
  $('repostNote').textContent = Media.isVideo(p)
    ? (published ? '此帖已发过图文，这次会新发一条视频微博。' : '视频随原帖带入，只能改文字。')
    : '图片随原帖带入，只能改文字。';
  renderArea();
  $('repost').scrollIntoView({block:'nearest', behavior:'smooth'});
  void markRead([key]);
  try {
    const v = await request('/api/weibo/preview?' + new URLSearchParams({account:p.account, id:p.id}));
    if (generation !== repost.generation) return;
    repost.preview = v;
    const user = v.user?.loggedIn ? v.user.name : '';
    $('repostAccount').innerHTML = user ? weiboAvatar(user) + '<span>发布账号 <b>' + esc(user) + '</b></span><span>· 公开发布</span>' : '<span>发送时使用 Safari 里登录的微博账号</span>';
    $('repostImages').className = v.video ? 'media' : 'media photo-grid cols-' + columns(v.images.length);
    $('repostImages').innerHTML = v.video
      ? (v.videoPreview ? '<video controls playsinline preload="metadata" src="' + esc(v.videoPreview.url) + '" poster="' + esc(v.videoPreview.poster) + '"></video>' : thumbs(p, Media.forPost(p), 1))
      : v.images.map((m, i) => '<span class="thumb sk"><img src="' + esc(m.url) + '" alt="第 ' + (i + 1) + ' 张图片" referrerpolicy="no-referrer"></span>').join('');
    $('repostText').value = v.text; updateCount();
    $('repostMessage').textContent = v.problem || (v.video && !v.videoPreview ? '视频会在发送时下载。' : '加入队列后在后台发送，关掉页面也不影响。');
    $('publishWeibo').disabled = !!v.problem;
  } catch (e) {
    if (generation !== repost.generation) return;
    $('repostMessage').textContent = e.message;
  }
}
function updateCount() { $('repostCount').textContent = $('repostText').value.length + ' / 2000'; }
$('repostText').addEventListener('input', updateCount);
$('repostClose').onclick = $('repostCancel').onclick = closeRepost;
async function queuePost(key, text) {
  const p = postBy(key);
  const r = await request('/api/weibo/queue', {account:p.account, id:p.id, ...(text === undefined ? {} : {text})});
  accept(r); seen.set(r.publication.id, r.publication.status);
  toast('已加入发送队列，会在后台发送，结果会提醒你');
}
$('repostForm').onsubmit = async e => {
  e.preventDefault();
  if (repost.submitting || !repost.preview || repost.preview.problem) return;
  repost.submitting = true; $('publishWeibo').disabled = true;
  try { await queuePost(repost.key, $('repostText').value); repost.submitting = false; closeRepost(); await reloadFeed(); }
  catch (err) { $('repostMessage').textContent = err.message; $('publishWeibo').disabled = false; }
  finally { repost.submitting = false; }
};
// Publications: settle an unconfirmed one, cancel one still waiting, or send a failed one again.
async function act(id, action) {
  try {
    const r = await request('/api/weibo/publications/' + id, {action});
    accept(r); seen.set(r.publication.id, r.publication.status);
    await reloadFeed();
    toast(action === 'cancel' ? '已取消，没有发出' : action === 'retry' ? '已重新加入发送队列' : r.publication.weiboId ? '已在微博主页找到这条，已标为已发布' : '已标为已发出');
  } catch (err) { toast(err.message); }
}
async function resend(id) {
  const r = (s.publications || []).find(v => v.id === id);
  if (!r) return;
  const slash = r.postKey.indexOf('/');
  try {
    const result = await request('/api/weibo/queue', {account:r.postKey.slice(0, slash), id:r.postKey.slice(slash + 1), ...(r.edited ? {text:r.text} : {})});
    accept(result); seen.set(result.publication.id, result.publication.status); await reloadFeed();
    toast('已重新加入发送队列');
  } catch (err) { toast(err.message); }
}
async function markRead(keys, read = true) {
  try { accept(await request('/api/posts/read', {keys, read})); } catch (err) { toast(err.message); }
}

/* ---------- 媒体预览 ---------- */
let viewing = [], viewIndex = 0;
function showMedia() {
  const m = viewing[viewIndex];
  if (!m) return;
  $('mediaTitle').textContent = m.type === 'video' ? '视频预览' : '图片预览';
  $('mediaPosition').textContent = (viewIndex + 1) + ' / ' + viewing.length;
  $('mediaPrev').disabled = viewIndex === 0; $('mediaNext').disabled = viewIndex === viewing.length - 1;
  $('mediaStage').innerHTML = m.type === 'video' && m.url
    ? '<video controls playsinline preload="metadata"' + (m.poster ? ' poster="' + esc(m.poster) + '"' : '') + ' src="' + esc(m.url) + '"></video>'
    : '<img src="' + esc(m.type === 'video' ? m.poster : m.url) + '" alt="' + esc(m.alt || '帖子图片') + '" referrerpolicy="no-referrer">';
  $('mediaHint').textContent = m.url?.startsWith('/media/videos/') ? '视频已保存在本地，转发时会上传这份文件。'
    : m.type === 'video' && !m.url ? '这里只有视频封面，原站没有提供可直接播放的地址。'
    : m.url?.startsWith('/media/archive/') ? '已保存在本地，可离线预览。'
    : '图片地址可能过期，加载失败时重新轮询即可刷新。';
}
$('mediaPrev').onclick = () => { if (viewIndex > 0) { viewIndex--; showMedia(); } };
$('mediaNext').onclick = () => { if (viewIndex < viewing.length - 1) { viewIndex++; showMedia(); } };
$('mediaViewer').addEventListener('close', () => { $('mediaStage').replaceChildren(); viewing = []; });
document.addEventListener('keydown', e => {
  if (!$('mediaViewer').open) return;
  if (e.key === 'ArrowLeft') $('mediaPrev').click();
  if (e.key === 'ArrowRight') $('mediaNext').click();
});
document.addEventListener('error', e => {
  if (!['IMG', 'VIDEO'].includes(e.target.tagName)) return;
  if (e.target.closest('#mediaStage')) $('mediaHint').textContent = '加载失败：地址可能已过期或原站限制访问。重新轮询可刷新，或查看原帖。';
  const thumb = e.target.closest('.thumb');
  if (thumb && !thumb.classList.contains('failed')) { thumb.classList.add('failed'); thumb.insertAdjacentHTML('beforeend', icon('mountain') + '<span class="label">加载失败</span>'); }
}, true);

/* ---------- 账号编辑 ---------- */
function openEditor(id) {
  if (running || fatal) return toast('正在轮询，结束后再修改账号');
  editing = id;
  const a = s.accounts.find(v => v.id === id);
  $('formtitle').textContent = a ? '编辑关注账号' : '添加关注账号';
  $('platform').disabled = !!a; $('handle').disabled = !!a;
  $('platform').value = a?.platform || 'x'; $('handle').value = a?.handle || ''; $('tag').value = a?.tag || '';
  $('tagwrap').hidden = $('platform').value !== 'x'; $('accountError').textContent = '';
  $('editor').showModal();
}
$('platform').onchange = () => { $('tagwrap').hidden = $('platform').value !== 'x'; };
$('add').onclick = $('sideadd').onclick = () => openEditor(null);
$('accountForm').onsubmit = async e => {
  e.preventDefault();
  try {
    const a = Monitor.normalize($('platform').value, $('handle').value, $('tag').value);
    const old = s.accounts.find(v => v.id === a.id);
    if (!editing && old) throw Error('这个账号已经在关注列表里了');
    if (old) { if (old.tag !== a.tag) old.frontier = []; old.tag = a.tag; } else s.accounts.push(a);
    await saveSettings();
    $('editor').close(); toast('账号已保存');
  } catch (err) { $('accountError').textContent = err.message; }
};
$('removeConfirm').onclick = async () => {
  const id = $('removeConfirm').dataset.target;
  $('removeDialog').close();
  if (running || fatal) return toast('正在轮询，结束后再修改账号');
  s.accounts = s.accounts.filter(a => a.id !== id);
  if (who === id) who = '';
  await saveSettings().catch(() => {});
};

/* ---------- 点击分发 ---------- */
document.addEventListener('click', async e => {
  const c = e.target.closest('button');
  if (!c || c.disabled) return;
  const d = c.dataset;
  if (d.close) return $(d.close).close();
  if (d.repost) return void openRepost(d.repost);
  if (d.quick) {
    c.disabled = true;
    try { await queuePost(d.quick); } catch (err) { toast(err.message); }
    return void reloadFeed();
  }
  if (d.act) return void act(d.id, d.act);
  if (d.resend) return void resend(d.resend);
  if (d.read) { previewed.delete(d.read); rememberPreviews(); await markRead([d.read], d.to === '1'); return void reloadFeed(); }
  if (d.readall) {
    try { accept(await request('/api/posts/read', {all:true, ...(who ? {account:who} : platformFilter !== 'all' ? {platform:platformFilter} : {})})); toast('已全部标为已读'); }
    catch (err) { toast(err.message); }
    page = 1; return void reloadFeed();
  }
  if (d.preview) {
    if (postBy(d.preview)?.unread) { previewed.add(d.preview); rememberPreviews(); }
    viewing = Media.forPost(postBy(d.preview)); viewIndex = Number(d.slide) || 0;
    showMedia(); return $('mediaViewer').showModal();
  }
  if (d.video) {
    const p = postBy(d.video);
    try { await request('/api/videos/prepare', {account:p.account, id:p.id}); await refresh(); render(); toast('开始下载视频，完成后可以预览和转发'); }
    catch (err) { toast(err.message); }
    return;
  }
  if (d.poll) {
    const a = s.accounts.find(v => v.id === d.poll);
    try { accept(await request('/api/poll', {account:d.poll})); render(); toast('开始检查 @' + a.handle + '，结果会出现在轮询记录里'); }
    catch (err) { toast(err.message); }
    return;
  }
  if (d.edit) return openEditor(d.edit);
  if (d.enable || d.remove) {
    if (running || fatal) return toast('正在轮询，结束后再修改账号');
    const a = s.accounts.find(v => v.id === (d.enable || d.remove));
    if (d.remove) {
      $('removeConfirm').dataset.target = a.id;
      $('removeMessage').textContent = '移除 @' + a.handle + ' 后不再检查这个账号，已收录的原帖仍然保留。';
      return $('removeDialog').showModal();
    }
    a.enabled = !a.enabled;
    return void saveSettings().catch(() => {});
  }
  const previousList = [tab, view, who, platformFilter, page].join('|');
  if (d.view) { tab = d.view; who = ''; platformFilter = 'all'; page = 1; }
  else if (d.who) { who = d.who; platformFilter = 'all'; tab = 'feed'; page = 1; }
  else if (d.filter) { platformFilter = d.filter; who = ''; page = 1; }
  else if (d.vf) { view = d.vf; page = 1; }
  else if (d.pf) pubFilter = d.pf;
  else if (d.page) page = Number(d.page);
  else return;
  if (repost.key) closeRepost();
  const navigation = ++listNavigation;
  ++feedRequest;
  if (previewed.size && previousList !== [tab, view, who, platformFilter, page].join('|')) {
    try { await commitPreviews(); } catch (err) { toast('已读状态待同步：' + err.message); }
    if (navigation !== listNavigation) return;
  }
  if (tab === 'feed') {
    const cached = feedCache.get(feedKey());
    if (cached) {
      feed = cached;
      render();
    } else {
      feed = {items:[], total:0, page, pages:1, loading:true};
      render();
      try { if (!await loadFeed()) return; }
      catch (err) { toast(err.message); feed.loading = false; }
      renderArea();
    }
  } else render();
  window.scrollTo({top:d.page || d.vf || d.filter || d.pf ? $('area').offsetTop - 20 : 0});
});

// Opening the original post counts as reading it.
document.addEventListener('click', e => { const a = e.target.closest('a[data-opened]'); if (a) void markRead([a.dataset.opened]); });

/* ---------- 状态区操作 ---------- */
$('interval').oninput = () => { $('saveinterval').hidden = false; };
$('interval').onkeydown = e => { if (e.key === 'Enter') $('saveinterval').click(); };
$('saveinterval').onclick = async () => {
  const n = Number($('interval').value);
  if (!Number.isInteger(n) || n < 1 || n > 10080) return toast('请输入 1 到 10080 之间的整数分钟数');
  s.interval = n;
  $('saveinterval').hidden = true;
  await saveSettings().then(() => toast('检查间隔已更新'), () => {});
};
$('toggle').onclick = async () => { s.auto = !s.auto; await saveSettings().catch(() => {}); };
$('notificationToggle').onclick = async () => {
  $('notificationToggle').disabled = true;
  try { accept(await request('/api/notifications', {enabled:!s.notifications})); }
  catch (err) { toast(err.message); }
  finally { renderChrome(); }
};
$('video4k').onclick = async () => {
  s.video4k = !s.video4k;
  await saveSettings().then(() => toast(s.video4k ? 'TikTok 视频之后按 4K 原画下载，文件更大、上传更慢' : 'TikTok 视频之后按 1080p 下载'), () => {});
};
$('manual').onclick = async () => {
  try { accept(await request('/api/poll', {})); render(); toast('开始检查，结果会出现在轮询记录里'); }
  catch (err) { toast(err.message); }
};
$('cleanup').onclick = async () => {
  $('cleanup').disabled = true;
  try { const r = await request('/api/videos/cleanup', {}); accept(r); render(); toast('已清理 ' + size(r.freed) + ' 视频文件'); }
  catch (err) { toast(err.message); render(); }
};
async function checkLogins(force) {
  loginChecking = true; renderLogins();
  try { s.logins = await request('/api/logins', {force}); }
  catch (err) { toast('登录检测失败：' + err.message); }
  finally { loginChecking = false; renderLogins(); }
}
$('checkLogins').onclick = () => checkLogins(true);

/* ---------- 定时同步 ---------- */
// Sends run in the background; when one finishes while the page is open, say so.
function announce() {
  for (const r of s.publications || []) {
    const before = seen.get(r.id);
    seen.set(r.id, r.status);
    if (before === undefined || before === r.status) continue;
    if (r.status === 'published') toast('已发到微博：' + r.text.split('\n')[0].slice(0, 30));
    else if (r.status === 'failed') toast('微博没有发出：' + r.message);
    else if (r.status === 'unconfirmed') toast('微博发布结果未确认，请在发布记录里处理');
  }
}
let syncing = false;
async function tick() {
  if (document.hidden || syncing || fatal || $('editor').open || $('removeDialog').open || !$('saveinterval').hidden) return;
  syncing = true;
  try {
    const before = [revision, running, progress, storage.videoBytes, serviceError].join('|'), changed = revision;
    const current = await request('/api/activity');
    const restarted = instance !== current.instance;
    if (restarted || revision !== current.revision) await refresh();
    else {
      running = current.running; progress = current.progress;
      if (notificationStatus !== current.notificationStatus) {
        notificationStatus = current.notificationStatus; renderChrome();
      }
    }
    serviceError = '';
    announce();
    if (restarted || before !== [revision, running, progress, storage.videoBytes, serviceError].join('|')) {
      if (tab === 'feed' && (restarted || changed !== revision) && !repost.key) await loadFeed();
      renderChrome();
      if (!repost.key) renderArea(); // 转发气泡打开时不重画卡片，避免打断输入
    }
  } catch (err) {
    serviceError = '本地服务连接失败：' + err.message; renderChrome();
  } finally { syncing = false; }
}

(async () => {
  try {
    await commitPreviews().catch(err => toast('已读状态待同步：' + err.message));
    await refresh();
    if (s.version !== 1 || !Array.isArray(s.accounts) || !Array.isArray(s.runs)) throw Error('数据格式无法识别');
    for (const r of s.publications || []) seen.set(r.id, r.status);
    await loadFeed();
  } catch (err) {
    fatal = true; s = Monitor.seed(); serviceError = '本地数据无法打开，已停止写入：' + err.message;
    feed = {items:s.posts, total:s.posts.length, page:1, pages:1}; counts = {total:s.posts.length, unread:0, byAccount:{}};
    document.querySelectorAll('#add,#sideadd,#interval,#cleanup').forEach(b => { b.disabled = true; });
  }
  render();
  setInterval(tick, 2000);
  if (!fatal) void checkLogins(false);
})();
