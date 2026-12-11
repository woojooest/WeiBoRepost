'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Media = require('../web/media');
const {createArchive} = require('../backend/archive');

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'weiborepost-archive-'));
  const bytes = Buffer.from([255,216,255,217]);
  let calls = 0;
  const post = {account:'ig:test',id:'a',assets:[1,2].map(n => ({type:'image',url:'https://img.cdninstagram.com/'+n+'.jpg?oe=1'}))};
  const archive = createArchive({directory,persist:() => {},videos:{},fetchImage:async url => {
    calls++;
    if (calls === 2) throw Error('图片暂不可用');
    return {bytes,type:'image/jpeg'};
  }});
  try {
    const pending = archive.enqueue(post);
    archive.enqueue(post);
    await pending;
    assert.equal(post.archive.status, 'failed');
    assert.equal(calls, 2);
    post.assets[0].url = 'https://other.cdninstagram.com/1.jpg?oe=2';
    await archive.enqueue(post);
    assert.equal(post.archive.status, 'ready');
    assert.equal(calls, 3);
    for (const image of Media.forPost(post)) {
      assert.match(image.url, /^\/media\/archive\/[a-f0-9]{64}\.jpg$/);
      assert.deepEqual((await archive.readImage(image.url)).bytes, bytes);
    }
    assert.equal(calls, 3);
    assert.equal((await fs.readdir(directory)).length, 2);
    console.log('本地归档、重复触发、部分失败重试、签名更新和离线读取：通过');
  } finally { await fs.rm(directory, {recursive:true, force:true}); }
})().catch(err => { console.error(err); process.exitCode = 1; });
