'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Media = require('../web/media');
const {download, imageType} = require('./weibo');

const extensions = {'image/jpeg':'jpg', 'image/png':'png', 'image/gif':'gif', 'image/webp':'webp'};
const localFile = /^\/media\/archive\/([a-f0-9]{64}\.(?:jpg|png|gif|webp|mp4))$/;
const limit = 200 * 1024 * 1024;

async function saveClip(url, file) {
  const res = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(120000)});
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > limit) throw Error('轮播视频下载失败或超过 200 MB');
  const handle = await fs.open(file, 'wx', 0o600);
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > limit) throw Error('轮播视频超过 200 MB');
      await handle.writeFile(chunk);
    }
    const header = Buffer.alloc(12);
    // The first MP4 box identifies the file independently of the CDN response headers.
    const reader = await fs.open(file, 'r');
    try { await reader.read(header, 0, 12, 0); } finally { await reader.close(); }
    if (size < 12 || header.toString('ascii', 4, 8) !== 'ftyp') throw Error('下载内容不是 MP4');
  } finally { await handle.close(); }
}

function createArchive({directory, videos, persist, fetchImage = download}) {
  const scheduled = new Set();
  let chain = Promise.resolve();
  async function store(post) {
    post.archive ??= {files:{}};
    const files = post.archive.files;
    await fs.mkdir(directory, {recursive:true, mode:0o700});
    const assets = Media.normalize(post.assets);
    const multiple = assets.filter(a => a.type === 'video').length > 1;
    let failure;
    for (const a of assets) {
      if (a.type === 'video' && !multiple) continue;
      try {
        const url = Media.url(a.url);
        if (!url) throw Error('尚未取得媒体地址');
        const key = Media.assetKey(url);
        const saved = localFile.exec(files[key]);
        if (saved && await fs.stat(path.join(directory, saved[1])).then(s => s.isFile(), () => false)) continue;
        const hash = crypto.createHash('sha256').update(post.account + '/' + post.id + '/' + key).digest('hex');
        const tmp = path.join(directory, hash + '.' + crypto.randomUUID() + '.tmp');
        try {
          let ext = 'mp4';
          if (a.type === 'image') {
            const image = await fetchImage(url);
            ext = extensions[image.type];
            if (!ext) throw Error('图片格式无法识别');
            await fs.writeFile(tmp, image.bytes, {flag:'wx', mode:0o600});
          } else await saveClip(url, tmp);
          await fs.rename(tmp, path.join(directory, hash + '.' + ext));
          files[key] = '/media/archive/' + hash + '.' + ext;
        } finally { await fs.rm(tmp, {force:true}); }
      } catch (err) { failure = err; }
    }
    if (Media.isVideo(post) && !multiple) {
      try { await videos.ensure(post); } catch (err) { failure = err; }
    } else if (!assets.length && ['图片','轮播','快拍'].includes(post.media)) failure = Error('尚未取得媒体');
    if (failure) throw failure;
  }
  function enqueue(post) {
    if (scheduled.has(post)) return;
    scheduled.add(post);
    post.archive ??= {files:{}};
    post.archive.status = 'pending';
    chain = chain.then(async () => {
      try { await store(post); post.archive.status = 'ready'; delete post.archive.error; }
      catch (e) { post.archive.status = 'failed'; post.archive.error = e.message; }
      finally { scheduled.delete(post); persist(); }
    }).catch(err => console.error('归档保存失败', err.message));
    return chain;
  }
  async function readImage(url) {
    const match = localFile.exec(url);
    if (!match) return fetchImage(url);
    const bytes = await fs.readFile(path.join(directory, match[1]));
    return {bytes, type:imageType(bytes)};
  }
  return {enqueue, readImage};
}
module.exports = {createArchive, localFile};
