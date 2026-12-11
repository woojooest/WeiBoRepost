'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {files, delivered, match, watchStore} = require('../backend/notification-store');
const {createNotifications} = require('../backend/notifications');
const waits = require('../backend/notification-queue');
const fixture = path.join(__dirname, 'fixtures/notifications');
const base = Date.UTC(2026, 11, 11, 5, 33, 20);

// Same layout and archive format as the macOS store of notifications forwarded from iPhone.
const found = files(fixture);
assert.deepEqual(found.map(f => f.platform), ['ig', 'x']);
const ig = delivered('ig', found[0].file);
assert.equal(ig.length, 5);
assert.deepEqual(ig[0], {platform:'ig', id:'ig-post', time:base + 20000, title:'sample_creator', subtitle:'',
  message:'just shared a post. 🌙', category:'post', thread:'9+IGNotificationType.POST'});

// Only the account the notification is about, and only for posts.
const accounts = [
  {id:'ig:sample_creator', platform:'ig', handle:'sample_creator'},
  {id:'ig:another', platform:'ig', handle:'another'},
  {id:'x:sample_x', platform:'x', handle:'sample_x', name:'小月 🌙'},
  {id:'x:sample_creator', platform:'x', handle:'sample_creator'}
];
const ids = n => match(n, accounts).map(a => a.id);
const byId = Object.fromEntries(ig.map(n => [n.id, n]));
assert.deepEqual(ids(byId['ig-post']), ['ig:sample_creator']);
assert.deepEqual(ids(byId['ig-follow']), []);
assert.deepEqual(ids(byId['ig-dm']), []);
assert.deepEqual(ids(byId['ig-like']), []);
assert.deepEqual(ids(byId['ig-other']), []);
const [xName] = delivered('x', found[1].file);
assert.deepEqual(ids(xName), ['x:sample_x']);
assert.deepEqual(ids({platform:'x', title:'', message:'New post from @Sample_X: hi', category:'tweet.2'}), ['x:sample_x']);
assert.deepEqual(ids({platform:'x', title:'小月 🌙', message:'liked your post', category:'favorite'}), []);
assert.deepEqual(ids({platform:'x', title:'not_sample_x', message:'hi', category:'tweet.2'}), ['x:sample_creator']);
// An X post from an unknown name checks only the X accounts whose name is not known yet; once all are named, none.
const named = accounts.map(a => a.platform === 'x' ? {...a, name:a.name || 'Someone'} : a);
assert.deepEqual(match({platform:'x', title:'Sam', message:'Nice view', category:'tweet.2', thread:'sender'}, named), []);
assert.deepEqual(match({platform:'x', title:'Sam', message:'liked your post', category:'favorite'}, accounts), []);

// The site needs time to show a post just published: wait 10 s, then retry twice when nothing new shows up.
const queue = {}, t0 = 1000000;
waits.notified(queue, 'x:a', t0);
assert.deepEqual(waits.due(queue, ['x:a'], t0 + 9000), []);
assert.deepEqual(waits.due(queue, ['x:a'], t0 + 10000), ['x:a']);
waits.checked(queue, 'x:a', t0 + 10000, 0, t0 + 20000);
assert.deepEqual(queue['x:a'], {time:t0, tries:1, after:t0 + 40000});
waits.checked(queue, 'x:a', t0 + 40000, null, t0 + 50000);
assert.equal(queue['x:a'].after, t0 + 90000);
waits.checked(queue, 'x:a', t0 + 90000, 0, t0 + 100000);
assert.equal(queue['x:a'], undefined);
waits.notified(queue, 'x:a', t0);
waits.checked(queue, 'x:a', t0 + 10000, 1, t0 + 20000);
assert.equal(queue['x:a'], undefined);
waits.notified(queue, 'x:a', t0 + 5000);
waits.checked(queue, 'x:a', t0 + 1000, 0, t0 + 20000);
assert.equal(queue['x:a'].tries, 0);

// Each notification once, oldest first, never at or before the platform's cursor; X alerts count like banners.
const seen = [];
const statuses = [];
const stop = watchStore({dir:fixture, since:p => p === 'x' ? base : base + 15000, onNotification:n => seen.push(n.id), onStatus:s => statuses.push(s), interval:5});
setTimeout(() => {
  stop();
  assert.deepEqual(seen, ['ig-post', 'x-name']);
  assert.equal(statuses.at(-1), 'listening');
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-'));
  const n = createNotifications({enabled:() => true, since:() => 0, onNotification() {}, dir:missing});
  n.sync();
  assert.equal(n.status(), 'unavailable');
  n.close();
  assert.equal(n.status(), 'off');
  fs.rmSync(missing, {recursive:true});
  console.log('iPhone 通知存储读取、只查被提到的账号、忽略点赞关注私信、每条只处理一次、等 10 秒再查且没新帖再查两次：通过');
}, 40);
