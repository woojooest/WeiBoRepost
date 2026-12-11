'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// macOS keeps the notifications forwarded from iPhone here, one folder per app, listed in Library.plist.
const storeDir = path.join(os.homedir(), 'Library/Group Containers/group.com.apple.UserNotifications/Library/UserNotifications/Remote/default');
const bundles = {'com.burbn.instagram':'ig', 'com.atebits.Tweetie2':'x'};
const appleEpoch = 978307200000;

function parseBplist(buffer) {
  if (buffer.toString('latin1', 0, 8) !== 'bplist00') throw Error('not a binary plist');
  const trailer = buffer.length - 32;
  const offsetSize = buffer[trailer + 6], refSize = buffer[trailer + 7];
  const count = Number(buffer.readBigUInt64BE(trailer + 8)), top = Number(buffer.readBigUInt64BE(trailer + 16));
  const table = Number(buffer.readBigUInt64BE(trailer + 24));
  const uint = (at, size) => { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + buffer[at + i]; return v; };
  const offsets = Array.from({length:count}, (_, i) => uint(table + i * offsetSize, offsetSize));
  const cache = new Map();
  function read(ref) {
    if (cache.has(ref)) return cache.get(ref);
    let at = offsets[ref];
    const marker = buffer[at], type = marker >> 4, low = marker & 15;
    let length = low;
    at++;
    if (low === 15 && [4, 5, 6, 10, 12, 13].includes(type)) {
      const size = 1 << (buffer[at] & 15);
      length = uint(at + 1, size); at += 1 + size;
    }
    let value;
    if (type === 0) value = low === 8 ? false : low === 9 ? true : null;
    else if (type === 1) value = low === 3 ? Number(buffer.readBigInt64BE(at)) : uint(at, 1 << low);
    else if (type === 2) value = low === 2 ? buffer.readFloatBE(at) : buffer.readDoubleBE(at);
    else if (type === 3) value = new Date(appleEpoch + buffer.readDoubleBE(at) * 1000);
    else if (type === 4) value = buffer.subarray(at, at + length);
    else if (type === 5) value = buffer.toString('latin1', at, at + length);
    else if (type === 6) value = Buffer.from(buffer.subarray(at, at + length * 2)).swap16().toString('utf16le');
    else if (type === 8) value = {uid:uint(at, low + 1)};
    else if (type === 10 || type === 12) {
      value = [];
      cache.set(ref, value);
      for (let i = 0; i < length; i++) value.push(read(uint(at + i * refSize, refSize)));
    } else if (type === 13) {
      value = {};
      cache.set(ref, value);
      for (let i = 0; i < length; i++) value[read(uint(at + i * refSize, refSize))] = read(uint(at + (length + i) * refSize, refSize));
    } else throw Error('unsupported plist object');
    cache.set(ref, value);
    return value;
  }
  return read(top);
}

// Expands an NSKeyedArchiver plist into plain objects, arrays, strings and dates.
function unarchive(plist) {
  const objects = plist.$objects;
  const done = new Map();
  const isUid = v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && Number.isInteger(v.uid);
  function resolve(value) {
    if (isUid(value)) value = objects[value.uid];
    if (value === '$null') return null;
    if (!value || typeof value !== 'object' || Buffer.isBuffer(value) || value instanceof Date) return value;
    if (done.has(value)) return done.get(value);
    if ('NS.string' in value) return value['NS.string'];
    if ('NS.time' in value) return new Date(appleEpoch + value['NS.time'] * 1000);
    if ('NS.keys' in value) {
      const out = {}; done.set(value, out);
      value['NS.keys'].forEach((k, i) => { out[resolve(k)] = resolve(value['NS.objects'][i]); });
      return out;
    }
    const list = 'NS.objects' in value ? value['NS.objects'] : Array.isArray(value) ? value : null;
    if (list) { const out = []; done.set(value, out); for (const v of list) out.push(resolve(v)); return out; }
    const out = {}; done.set(value, out);
    for (const [k, v] of Object.entries(value)) if (k !== '$class') out[k] = resolve(v);
    return out;
  }
  return resolve(plist.$top.root);
}

const readArchive = file => unarchive(parseBplist(fs.readFileSync(file)));
const time = value => value instanceof Date ? value.getTime() : typeof value === 'number' ? appleEpoch + value * 1000 : 0;

// The X and Instagram notification files, located through Library.plist.
function files(dir = storeDir) {
  const library = readArchive(path.join(dir, 'Library.plist'));
  return Object.entries(bundles).flatMap(([bundle, platform]) => {
    const folder = library?.[bundle];
    return typeof folder === 'string' && /^[A-F0-9-]+$/i.test(folder) ? [{platform, file:path.join(dir, folder, 'DeliveredNotifications.plist')}] : [];
  });
}

function delivered(platform, file) {
  if (!fs.existsSync(file)) return [];
  const items = readArchive(file);
  return (Array.isArray(items) ? items : []).filter(n => n && typeof n === 'object').map(n => ({
    platform, id:String(n.AppNotificationIdentifier || ''), time:time(n.AppNotificationCreationDate),
    title:String(n.AppNotificationTitle || ''), subtitle:String(n.AppNotificationSubtitle || ''), message:String(n.AppNotificationMessage || ''),
    category:String(n.SBSPushStoreNotificationCategoryKey || ''), thread:String(n.SBSPushStoreNotificationThreadKey || '')}));
}

// Notifications about the user's own activity (likes, follows, messages, calls) never mean a new post.
const ignored = {
  ig:/^(direct|message|like|heart|comment|mentioned_comment|new_follower|private_user_follow_request|share_retry|two_factor|unsettled_ad_account|video_call|kIGDogfooding)/i,
  x:/^(favorite|retweet|follow|address_book|dm_|direct_message|group_message|message|secret_direct_message|xcall|fleets_seen_by|magic_rec_user)/i
};
const igIgnoredTypes = /IGNotificationType\.\w*(LIKE|COMMENT|FOLLOW|MENTION|DIRECT)/i;
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The tracked accounts a notification is about: its @handle anywhere, or its display name as the sender line.
// X post notifications carry only the display name, which is learned when an account is checked. A sender that
// matches no known name may belong to an account not checked yet, so those accounts are named by checking them.
function match(notification, accounts) {
  const found = matchKnown(notification, accounts);
  if (found.length || notification.platform !== 'x' || ignored.x.test(notification.category || '') || !(notification.title || '').trim()) return found;
  return accounts.filter(a => a.platform === 'x' && !a.name);
}
function matchKnown(notification, accounts) {
  if (ignored[notification.platform]?.test(notification.category || '')) return [];
  if (notification.platform === 'ig' && igIgnoredTypes.test(notification.thread || '')) return [];
  const {title = '', subtitle = '', message = ''} = notification;
  const text = [title, subtitle, message].join('\n');
  const sender = [title, subtitle].map(s => s.trim().toLowerCase()).filter(Boolean);
  return accounts.filter(a => {
    if (a.platform !== notification.platform) return false;
    if (new RegExp('(^|[^\\w.])@?' + escape(a.handle) + '(?!\\w)', 'i').test(text)) return true;
    const name = a.name?.trim().toLowerCase();
    return !!name && sender.some(s => s === name || s.startsWith(name + ' ') || s.startsWith(name + ':'));
  });
}

// Checks the store every two seconds: a notification disappears once it is cleared on the iPhone or Mac.
function watchStore({dir = storeDir, since, onNotification, onStatus, interval = 2000}) {
  let timer, stopped = false;
  const stamps = new Map(), seen = new Set();
  function check() {
    if (stopped) return;
    try {
      if (!fs.existsSync(path.join(dir, 'Library.plist'))) onStatus('unavailable');
      else {
        for (const {platform, file} of files(dir)) {
          const stamp = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
          if (stamps.get(file) === stamp) continue;
          const list = delivered(platform, file);
          stamps.set(file, stamp);
          for (const n of list.sort((a, b) => a.time - b.time)) {
            if (!n.id || seen.has(n.id)) continue;
            seen.add(n.id);
            if (n.time > since(platform)) onNotification(n);
          }
        }
        onStatus('listening');
      }
    } catch { onStatus('error'); }
    if (!stopped) timer = setTimeout(check, interval);
  }
  check();
  return () => { stopped = true; clearTimeout(timer); };
}

module.exports = {parseBplist, unarchive, delivered, files, match, watchStore, storeDir};
