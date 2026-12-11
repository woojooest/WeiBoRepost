// Run with the bundled Node binary. All paths derive from the installed bundle and current user.
// Opening the app runs this every time: the service is (re)registered whenever the bundle's
// location or version differs from the registered one, so a replaced app takes over its own service.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const support = path.join(os.homedir(), 'Library/Application Support/WeiBoRepost');
const label = 'com.weiborepost.server';
const plist = path.join(os.homedir(), 'Library/LaunchAgents', label + '.plist');
const domain = 'gui/' + process.getuid();
const job = domain + '/' + label;
const service = path.join(__dirname, 'service');
const readPlist = file => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', file]));
const version = readPlist(path.join(__dirname, '..', 'Info.plist')).CFBundleVersion;
const config = {
  Label:label, ProgramArguments:[process.execPath, path.join(service, 'server.js')],
  WorkingDirectory:support,
  EnvironmentVariables:{WEIBOREPOST_DATA_DIR:path.join(support, 'data'), WEIBOREPOST_VERSION:version, PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'},
  RunAtLoad:true, KeepAlive:true,
  StandardOutPath:path.join(support,'logs/server.log'), StandardErrorPath:path.join(support,'logs/server.log')
};
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ?
  Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

if (process.argv[2] === '--config') {
  process.stdout.write(JSON.stringify(config));
} else {
  fs.mkdirSync(config.EnvironmentVariables.WEIBOREPOST_DATA_DIR, {recursive:true,mode:0o700});
  fs.mkdirSync(path.dirname(config.StandardOutPath), {recursive:true,mode:0o700});
  fs.mkdirSync(path.dirname(plist), {recursive:true});
  const ctl = args => execFileSync('/bin/launchctl', args, {stdio:'ignore'});
  const loaded = () => { try { ctl(['print', job]); return true; } catch { return false; } };
  let current = null;
  try { current = readPlist(plist); } catch {}
  if (!current || !same(current, config)) {
    if (loaded()) {
      try { ctl(['bootout', job]); } catch {}
      // bootout returns before launchd has removed the job; bootstrap fails until it has.
      for (let i = 0; i < 50 && loaded(); i++) execFileSync('/bin/sleep', ['0.1']);
    }
    const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], {input:JSON.stringify(config)});
    const temp = plist + '.tmp';
    fs.writeFileSync(temp, xml, {mode:0o600});
    fs.renameSync(temp, plist);
  }
  if (!loaded()) ctl(['bootstrap', domain, plist]);
  ctl(['kickstart', job]);
}
