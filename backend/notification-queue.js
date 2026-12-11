'use strict';
// Accounts a notification named, waiting for their check: account id → {time of the latest notification,
// checks so far, earliest time of the next check}. A post just published can take a while to appear on the
// site, so the first check waits 10 s and a check that finds nothing new is repeated, at most three in all.
const firstWait = 10000, retryWait = 20000, maxChecks = 3;

function notified(queue, id, time) {
  if (!(queue[id]?.time >= time)) queue[id] = {time, tries:0, after:time + firstWait};
}
function due(queue, ids, now) { return ids.filter(id => queue[id] && now >= queue[id].after); }
// `added` is the number of new posts the check found, or null when it failed.
function checked(queue, id, started, added, now) {
  const wanted = queue[id];
  if (!wanted || wanted.time > started) return;
  if (!added && wanted.tries < maxChecks - 1) { wanted.tries++; wanted.after = now + retryWait * wanted.tries; }
  else delete queue[id];
}
module.exports = {notified, due, checked};
