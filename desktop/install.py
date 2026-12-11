"""Switch launchd and the app together, with a verified copy of the stopped service's data."""
import fcntl
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

stage, project = map(Path, sys.argv[1:])
target = stage.parent / 'WeiBoRepost.app'
previous = stage / 'previous.app'
plist = Path.home() / 'Library/LaunchAgents/com.weiborepost.server.plist'
support = Path.home() / 'Library/Application Support/WeiBoRepost'
data = support / 'data'
domain = 'gui/' + str(os.getuid())
job = domain + '/com.weiborepost.server'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def launch(*args, check=True):
    return subprocess.run(['/bin/launchctl', *args], check=check, capture_output=True)


def api(route):
    with opener.open('http://127.0.0.1:8765/api/' + route, timeout=2) as result:
        return json.load(result)


def digest(file):
    result = hashlib.sha256()
    with file.open('rb') as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b''):
            result.update(chunk)
    return result.digest()


def manifest(folder):
    result = {}
    for item in folder.rglob('*'):
        if item.is_symlink():
            raise ValueError('数据目录中存在符号链接，请检查 ' + str(item))
        if item.is_file():
            result[item.relative_to(folder)] = digest(item)
    return result


def check_idle(state):
    if any(p['status'] in ('queued', 'preparing', 'submitting', 'checking') for p in state.get('publications', [])):
        raise ValueError('请等微博发送队列完成后再迁移。')
    if any((p.get('video') or {}).get('status') == 'downloading' or
           (p.get('archive') or {}).get('status') == 'pending' for p in state['posts']):
        raise ValueError('请等媒体下载完成后再迁移。')


def save_plist(content):
    plist.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=plist.parent, delete=False) as tmp:
        tmp.write(content)
    os.replace(tmp.name, plist)


def install():
    if target.exists():
        with (target / 'Contents/Info.plist').open('rb') as file:
            if plistlib.load(file)['CFBundleIdentifier'] != 'local.weiborepost.desktop':
                raise ValueError('目标位置已有其他同名应用。')
    old = plist.read_bytes() if plist.exists() else None
    config = plistlib.loads(old) if old else {}
    env = config.get('EnvironmentVariables', {})
    source = Path(env.get('WEIBOREPOST_DATA_DIR', Path(config.get('WorkingDirectory', project)) / 'data'))
    legacy_state = Path(env.get('WEIBOREPOST_STATE', source / 'state.json'))
    if old and not legacy_state.is_file() and not (data / 'state.json').is_file():
        raise ValueError('找不到原服务的状态文件，已停止迁移。')
    if source != data and data.exists() and (legacy_state.exists() or not (data / 'state.json').is_file()):
        raise ValueError('新旧数据目录同时存在或目标不完整，已保留两处数据。')
    loaded = launch('print', job, check=False).returncode == 0
    if loaded:
        health = api('health')
        if health.get('service') != 'WeiBoRepost' or health.get('running'):
            raise ValueError('请等当前轮询完成再迁移。')
    if legacy_state.exists():
        check_idle(json.loads(legacy_state.read_text()))
    try:
        occupied = api('health')
    except urllib.error.URLError:
        occupied = None
    if occupied and not loaded:
        raise ValueError('端口上已有独立启动的工作台，请先正常退出该服务。')

    stopped = swapped = registered = migrated = False
    try:
        if loaded:
            launch('bootout', job)
            stopped = True
            for _ in range(80):
                if launch('print', job, check=False).returncode != 0:
                    try:
                        api('health')
                    except urllib.error.URLError:
                        break
                time.sleep(.1)
            else:
                raise RuntimeError('原服务尚未退出。')
        if source != data and not data.exists() and legacy_state.exists():
            # Publish the whole snapshot in one rename, including downloaded media and prior backups.
            baseline = json.loads(legacy_state.read_text())
            check_idle(baseline)
            with tempfile.TemporaryDirectory(dir=support, prefix='.migration-') as temp:
                snapshot = Path(temp) / 'data'
                original = manifest(source)
                shutil.copytree(source, snapshot)
                if manifest(snapshot) != original:
                    raise ValueError('迁移副本校验失败。')
                if legacy_state != source / 'state.json':
                    shutil.copy2(legacy_state, snapshot / 'state.json')
                    if digest(legacy_state) != digest(snapshot / 'state.json'):
                        raise ValueError('状态文件校验失败。')
                snapshot.rename(data)
                migrated = True
            print(f'迁移校验通过，{len(original)} 个文件，{len(baseline["posts"])} 条帖子。', flush=True)
        data.mkdir(mode=0o700, exist_ok=True)
        (support / 'logs').mkdir(mode=0o700, exist_ok=True)
        if target.exists():
            target.rename(previous)
        (stage / target.name).rename(target)
        swapped = True
        runtime = target / 'Contents/Helpers/node'
        agent = target / 'Contents/Resources/agent.js'
        config = json.loads(subprocess.check_output([runtime, agent, '--config']))
        save_plist(plistlib.dumps(config))
        launch('bootstrap', domain, str(plist))
        registered = True
        for _ in range(60):
            try:
                if api('health').get('service') == 'WeiBoRepost':
                    break
            except (OSError, ValueError):
                pass
            time.sleep(.2)
        else:
            raise RuntimeError('内置服务启动失败，请检查应用支持目录中的 logs/server.log。')
    except BaseException:
        if registered:
            launch('bootout', job, check=False)
        if swapped:
            target.rename(stage / target.name)
        if previous.exists():
            previous.rename(target)
        if old:
            save_plist(old)
        elif plist.exists():
            plist.unlink()
        if migrated:
            # Retain even a failed migration snapshot without masking the original on retry.
            data.rename(Path(tempfile.mkdtemp(prefix='migration-backup-', dir=support)) / 'data')
        if stopped and old:
            launch('bootstrap', domain, str(plist))
        raise
    if previous.exists():
        shutil.rmtree(previous)


support.mkdir(parents=True, exist_ok=True, mode=0o700)
with (support / '.install.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    install()
