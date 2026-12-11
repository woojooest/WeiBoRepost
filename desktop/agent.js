// Run with the bundled Node binary. All paths derive from the installed bundle and current user.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const support = path.join(os.homedir(), 'Library/Application Support/WeiBoRepost');
const label = 'com.weiborepost.server';
const plist = path.join(os.homedir(), 'Library/LaunchAgents', label + '.plist');
const domain = 'gui/' + process.getuid();
const service = path.join(__dirname, 'service');
const config = {
  Label:label, ProgramArguments:[process.execPath, path.join(service, 'server.js')],
  WorkingDirectory:support,
  EnvironmentVariables:{WEIBOREPOST_DATA_DIR:path.join(support, 'data'), PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'},
  RunAtLoad:true, KeepAlive:true,
  StandardOutPath:path.join(support,'logs/server.log'), StandardErrorPath:path.join(support,'logs/server.log')
};
if (process.argv[2] === '--config') {
  process.stdout.write(JSON.stringify(config));
} else {
  fs.mkdirSync(config.EnvironmentVariables.WEIBOREPOST_DATA_DIR, {recursive:true,mode:0o700});
  fs.mkdirSync(path.dirname(config.StandardOutPath), {recursive:true,mode:0o700});
  fs.mkdirSync(path.dirname(plist), {recursive:true});
  if (!fs.existsSync(plist)) {
    const xml = execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','--','-'],{input:JSON.stringify(config)});
    fs.writeFileSync(plist,xml,{flag:'wx',mode:0o600});
  }
  const ctl = args => execFileSync('/bin/launchctl', args, {stdio:'ignore'});
  try { ctl(['print', domain+'/'+label]); }
  catch { ctl(['bootstrap', domain, plist]); }
  ctl(['kickstart', domain+'/'+label]);
}
