'use strict';
const {watchStore} = require('./notification-store');

// Reads the X and Instagram notifications that macOS receives from the iPhone. Needs no extra permission.
function createNotifications({enabled, since, onNotification, dir}) {
  let stopWatch = null, status = 'off';
  function stop() { stopWatch?.(); stopWatch = null; status = 'off'; }
  function start() {
    if (stopWatch) return;
    if (process.platform !== 'darwin') { status = 'unsupported'; return; }
    stopWatch = watchStore({dir, since, onNotification, onStatus:s => { status = s; }});
  }
  return {sync() { if (enabled()) start(); else stop(); }, status:() => status, close:stop};
}
module.exports = {createNotifications};
