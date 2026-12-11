'use strict';
const assert=require('node:assert/strict');
const {createWeibo,crc32,imageType}=require('../backend/weibo');
const page=require('../native/weibo-page');
const vm=require('node:vm');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {sources,needsVideo,sourceURL}=require('../backend/videos');
const delay=()=>new Promise(r=>setImmediate(r));
// Waits until the send queue has nothing left in flight.
async function idle(state){for(let i=0;i<400;i++){if(!state.publications.some(r=>['queued','preparing','submitting','checking'].includes(r.status)))return;await new Promise(r=>setTimeout(r,2));}throw Error('queue did not settle');}
const post={account:'ig:test',id:'one',author:'test',url:'https://www.instagram.com/p/one/',caption:'Original',media:'图片',assets:[{type:'image',url:'https://scontent.cdninstagram.com/photo.jpg'}]};
function setup(handler,extra={}){
 const state={posts:[{...post},{...post,id:'two',url:'https://www.instagram.com/p/two/',caption:'Second'}],publications:[],...extra},told=[];let saves=0;
 const service=createWeibo({state:()=>state,persist:()=>saves++,notify:r=>told.push(r.status),fetchImage:async()=>({bytes:Buffer.from([255,216,255]),type:'image/jpeg'}),transport:async input=>handler(input),confirmDelay:1,confirmTries:2,retryDelay:1});
 return {service,state,told,get saves(){return saves;}};
}
const ok=extra=>async input=>{
 if(input.op==='status')return {loggedIn:true,uid:'123',name:'Test'};
 if(input.op==='upload')return {pid:'image1'};
 return extra(input);
};
(async()=>{
 assert.equal(crc32(Buffer.from('123456789')),0xcbf43926);
 assert.equal(imageType(Buffer.from([255,216,255])),'image/jpeg');
 assert.throws(()=>imageType(Buffer.from('<html>Not an image</html>')));
 // Direct repost: the post's own text goes into the queue and is sent in the background.
 const sent=[];
 const a=setup(ok(input=>{if(input.op==='publish'){sent.push(input.text);return {status:'published',weiboId:'456',url:'https://weibo.com/detail/456',message:'成功'};}}));
 assert.equal(a.service.preview(post.account,post.id).text,'Original\n\n来源：Instagram @test\n\nhttps://www.instagram.com/p/one/');
 const direct=a.service.queue(post.account,post.id);
 assert(['queued','preparing'].includes(direct.status));assert(a.saves>0,'the queued post is saved before anything is sent');
 assert.throws(()=>a.service.queue(post.account,post.id),/发送队列/,'a queued post cannot be queued twice');
 // Edited repost: the user's text is sent; posts go out one at a time, oldest first.
 const edited=a.service.queue(post.account,'two','Edited');
 await idle(a.state);
 assert.deepEqual(sent,['Original\n\n来源：Instagram @test\n\nhttps://www.instagram.com/p/one/','Edited']);
 assert.equal(direct.status,'published');assert.equal(edited.status,'published');assert.deepEqual(a.told,['published','published']);
 assert.notEqual(direct.id,'456','internal id must survive Weibo id receipt');
 assert.throws(()=>a.service.queue(post.account,post.id),/已发布/);
 assert.match(a.service.preview(post.account,post.id).problem,/已发布/);
 // Failed attempts work like drafts: once the post goes out they are removed; other posts' failures stay.
 const d=setup(ok(input=>{if(input.op==='publish')return {status:'published',weiboId:'9'};}));
 d.state.publications.push({id:'old-1',postKey:post.account+'/'+post.id,status:'failed',text:'x',createdAt:1},{id:'old-2',postKey:post.account+'/'+post.id,status:'cancelled',text:'x',createdAt:2},{id:'other',postKey:post.account+'/two',status:'failed',text:'x',createdAt:3});
 const winner=d.service.queue(post.account,post.id);await idle(d.state);
 assert.equal(winner.status,'published');
 assert.deepEqual(d.state.publications.map(r=>r.id),[winner.id,'other'],'earlier failed sends of a published post are removed');
 // The Weibo account shown when queuing must still be the one in Safari when sending.
 let bPosts=0;
 const b=setup(ok(input=>{if(input.op==='publish'){bPosts++;return {status:'published'};}}),{logins:{weibo:{loggedIn:true,uid:'999',name:'Other'}}});
 const switched=b.service.queue(post.account,post.id);await idle(b.state);
 assert.equal(bPosts,0);assert.equal(switched.status,'failed');assert.match(switched.message,/切换/);assert.deepEqual(b.told,['failed']);
 // A failed preparation (nothing published yet) starts over once by itself; an account switch is never retried.
 let uploads=0,hPosts=0;
 const h=setup(ok(input=>{if(input.op==='publish'){hPosts++;return {status:'published',weiboId:'2'};}}));
 h.state.posts[0].assets=[{type:'image',url:'https://scontent.cdninstagram.com/flaky.jpg'}];
 const flaky=createWeibo({state:()=>h.state,persist:()=>{},retryDelay:1,fetchImage:async()=>{if(++uploads===1)throw Error('图片读取超时');return {bytes:Buffer.from([255,216,255]),type:'image/jpeg'};},transport:ok(input=>{if(input.op==='publish'){hPosts++;return {status:'published',weiboId:'2'};}})});
 const second=flaky.queue(post.account,post.id);await idle(h.state);
 assert.equal(second.status,'published');assert.equal(uploads,2);assert.equal(hPosts,1);
 let switches=0;
 const k=setup(async input=>{if(input.op==='status'){switches++;return {loggedIn:true,uid:'999',name:'Other'};}},{logins:{weibo:{loggedIn:true,uid:'123',name:'Test'}}});
 k.service.queue(post.account,post.id);await idle(k.state);
 assert.equal(switches,1,'an account switch stops the send without retrying');
 let gaveUp=0;
 const m=setup(async input=>{if(input.op==='status')return {loggedIn:true,uid:'123',name:'Test'};if(input.op==='upload'){gaveUp++;throw Error('微博操作未在期限内返回');}});
 const twice=m.service.queue(post.account,post.id);await idle(m.state);
 assert.equal(twice.status,'failed');assert.equal(gaveUp,2,'one automatic retry, then the failure is reported');
 // A lost reply is checked on the Weibo page and never reported as sent or failed.
 const c=setup(async input=>{
  if(input.op==='status')return {loggedIn:true,uid:'123',name:'Test'};
  if(input.op==='upload')return {pid:'image1'};
  throw Error('lost reply');
 });
 const lost=c.service.queue(post.account,post.id,'Edited');
 await idle(c.state);
 assert.equal(lost.status,'unconfirmed');assert.match(lost.message,/已发出.*重试/);assert.deepEqual(c.told,['unconfirmed']);
 assert.throws(()=>c.service.queue(post.account,post.id),/未确认/,'an unsettled post is not published twice by accident');
 await assert.rejects(c.service.resolve(lost.id,'other'),/未知操作/);
 const again=await c.service.resolve(lost.id,'retry');
 assert.equal(lost.status,'failed');assert(['queued','preparing'].includes(again.status));assert.equal(again.text,'Edited');
 // A direct repost tried again takes the current default text; an edited one keeps the user's words.
 await idle(c.state);
 const quick=c.service.queue(post.account,'two');await idle(c.state);
 assert.equal(quick.edited,false);quick.text='Old default without source';
 const fresh=await c.service.resolve(quick.id,'retry');
 assert.equal(fresh.text,c.service.preview(post.account,'two').text||'Second\n\n来源：Instagram @test\n\nhttps://www.instagram.com/p/two/');
 assert.match(fresh.text,/来源：Instagram @test/);await idle(c.state);
 await assert.rejects(c.service.resolve(lost.id,'retry'),/已有结果/);
 await idle(c.state);
 // Weibo accepts a video post without an id: the post is then found on the account's own page.
 let finds=0;
 const e=setup(ok(input=>{
  if(input.op==='publish')return {status:'unconfirmed',message:'微博接受了请求，但没有返回帖子编号。'};
  if(input.op==='find'){assert.equal(input.text,'Edited');assert(input.since>0);return {id:++finds===2?'789':''};}
 }));
 const accepted=e.service.queue(post.account,post.id,'Edited');await idle(e.state);
 assert.equal(accepted.status,'published');assert.equal(accepted.url,'https://weibo.com/detail/789');assert.equal(finds,2);
 // Nothing found: the user can say it went out; the record then links to the account's page.
 const f=setup(ok(input=>{
  if(input.op==='publish')return {status:'unconfirmed',message:'微博接受了请求，但没有返回帖子编号。'};
  if(input.op==='find')return {id:''};
 }));
 const missing=f.service.queue(post.account,post.id,'Edited');await idle(f.state);
 assert.equal(missing.status,'unconfirmed');
 f.state.publications.push({id:'old-f',postKey:missing.postKey,status:'failed',text:'x',createdAt:1});
 await f.service.resolve(missing.id,'published');
 assert(!f.state.publications.some(r=>r.id==='old-f'),'confirming a send by hand also removes its failed attempts');
 assert.equal(missing.status,'published');assert.equal(missing.url,'https://weibo.com/u/123');
 assert.throws(()=>f.service.queue(post.account,post.id),/已发布/);
 // A post can be cancelled while it waits or uploads, but never once it has been handed to Weibo.
 let release,gPosts=0;const gate=new Promise(r=>release=r);
 const g=setup(async input=>{
  if(input.op==='status')return {loggedIn:true,uid:'123',name:'Test'};
  if(input.op==='upload'){await gate;return {pid:'image1'};}
  if(input.op==='publish'){gPosts++;return {status:'published',weiboId:'1'};}
 });
 const slow=g.service.queue(post.account,post.id);
 for(let i=0;i<20&&slow.status!=='preparing';i++)await delay();
 assert.equal(slow.status,'preparing');assert.equal(g.service.busy(),true);
 g.service.cancel(slow.id);release();await idle(g.state);await delay();
 assert.equal(slow.status,'cancelled');assert.equal(gPosts,0,'a cancelled post is never published');
 assert.throws(()=>g.service.cancel(slow.id),/已有结果/);
 assert.notEqual(g.service.queue(post.account,post.id).status,'cancelled','a cancelled post can be queued again');
 await idle(g.state);
 // Hiding reorders Safari's window list, so the new window's id must be read before it is hidden.
 const script=require('fs').readFileSync(require('path').join(__dirname,'../native/safari.applescript'),'utf8');
 assert(script.indexOf('set newId to id of w')>=0&&script.indexOf('set newId to id of w')<script.indexOf('visible of window id newId to false'),'safari.applescript: read the window id into newId before hiding, then hide by that id');
 assert(!/\bset (hidden|visible|name|id|index|bounds|URL) to\b/.test(script),'safari.applescript: these words are Safari properties; name the variable differently (e.g. wantHidden)');
 assert(!/(visible|miniaturized) of w to\b/.test(script),'safari.applescript: never hide or minimize through the loop variable w');
 // Page transport must retain text/photo IDs and keep the XSRF token inside Safari.
 let submitted;
 const context=vm.createContext({window:{},location:{origin:'https://weibo.com'},document:{cookie:'XSRF-TOKEN=private-token'},URLSearchParams,AbortController,setTimeout,clearTimeout,
 fetch:async(url,options)=>{if(url.includes('get_config'))return {ok:true,text:async()=>JSON.stringify({ok:1,data:{uid:'123',user:{screen_name:'Test'}}})};submitted={url,options};return {ok:true,text:async()=>JSON.stringify({ok:1,data:{idstr:'456'}})};}});
 const result=await vm.runInContext('('+page.toString()+')({op:"publish",uid:"123",text:"Edited",pictures:[{pid:"image1",type:"image/jpeg"}]})',context);
 assert.equal(result.status,'published');assert.equal(result.weiboId,'456');assert.equal(submitted.url,'/ajax/statuses/update');
 assert.equal(submitted.options.body.get('content'),'Edited');assert.equal(JSON.parse(submitted.options.body.get('pic_id'))[0].pid,'image1');
 assert(!JSON.stringify(result).includes('private-token'));
 // Finding a just-sent post: links are compared through url_struct because Weibo shortens them.
 const since=Date.parse('2026-12-09T10:00:00Z');
 const mine=[
  {idstr:'1',created_at:'Wed Dec 09 17:55:00 +0800 2026',text_raw:'Caption http://t.cn/A',url_struct:[{ori_url:'https://x.com/a/status/1'}]},
  {idstr:'2',created_at:'Wed Dec 09 18:01:00 +0800 2026',text_raw:'Caption http://t.cn/B',url_struct:[{ori_url:'https://x.com/a/status/2'}]},
  {idstr:'3',created_at:'Wed Dec 09 18:01:30 +0800 2026',text_raw:'Caption http://t.cn/C',url_struct:[{ori_url:'https://x.com/a/status/3'}]},
  {idstr:'4',created_at:'Wed Dec 09 18:02:00 +0800 2026',text_raw:'Story\n\nhttp://t.cn/D \u200b\u200b\u200b',url_struct:[{ori_url:'https://weibo.cn/sinaurl?toasturl=https%3A%2F%2Fwww.instagram.com%2Fp%2FX%2F'}]}];
 const listing=vm.createContext({window:{},location:{origin:'https://weibo.com'},document:{cookie:''},URL,URLSearchParams,AbortController,setTimeout,clearTimeout,
  fetch:async url=>({ok:true,text:async()=>JSON.stringify(url.includes('get_config')?{ok:1,data:{uid:'123',user:{screen_name:'Test'}}}:{ok:1,data:{list:mine}})})});
 const look=input=>vm.runInContext('('+page.toString()+')('+JSON.stringify({op:'find',uid:'123',since,...input})+')',listing);
 assert.equal((await look({text:'Caption\n\nhttps://x.com/a/status/3'})).id,'3');
 assert.equal((await look({text:'Caption\n\nhttps://x.com/a/status/1'})).id,'','posts from before the submission are not matched');
 assert.equal((await look({text:'Caption\n\nhttps://x.com/a/status/3',known:['3']})).id,'','a post already recorded is not matched again');
 assert.equal((await look({text:'Other\n\nhttps://x.com/a/status/2'})).id,'');
 assert.equal((await look({text:'Story\n\nhttps://www.instagram.com/p/X/'})).id,'4','zero-width spaces and wrapped links still match');
 const vp={...post,account:'x:test',id:'123',url:'https://x.com/test/status/123',media:'外链',caption:'Clip https://vt.tiktok.com/ZSsEdkcng/'};
 assert(needsVideo(vp));assert(sources(vp)[0].includes('vt.tiktok.com'));
 // A TikTok link in a photo post must not turn it into a video post (photos would be dropped).
 assert(!needsVideo({...vp,media:'图片',assets:[{type:'image',url:'https://pbs.twimg.com/a.jpg'}]}));
 assert(!needsVideo({...vp,media:'轮播'}));
 assert(needsVideo({...vp,media:'文字'}));
 assert.equal(sourceURL('https://tiktok.com.attacker.test/video/123'),'');
 assert.equal(sourceURL('file:///etc/passwd'),'');
 assert.equal(sourceURL('https://127.0.0.1/video.mp4'),'');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'weiborepost-video-test-')),videoFile=path.join(temp,'video.mp4');
 fs.writeFileSync(videoFile,'fake-video-bytes');
 try{
  const state={posts:[vp],publications:[]},calls=[];
  const service=createWeibo({state:()=>state,persist:()=>{},retryDelay:1,videos:{ensure:async()=>({path:videoFile,url:'/media/videos/'+'a'.repeat(32)+'/video.mp4',poster:'/media/videos/'+'a'.repeat(32)+'/poster.jpg',duration:19})},transport:async input=>{
    calls.push(input);
    if(input.op==='status')return {loggedIn:true,uid:'123',name:'Test'};
    if(input.op==='video_init')return {uploadId:'u1',mediaId:'video123',auth:'permit'};
    if(['video_chunk','video_finish','video_output'].includes(input.op))assert.equal(input.upload.auth,'permit','every video step carries the upload permit from the service, not from the page');
    if(input.op==='video_chunk')return {uploaded:true};
    if(input.op==='video_finish')return {finished:true};
    if(input.op==='video_output')return {ready:true,mediaId:'video123'};
    if(input.op==='publish')return {status:'published',weiboId:'789'};
  }});
  const clip=service.queue(vp.account,vp.id,'Clip');await idle(state);
  assert.deepEqual(calls.filter(v=>v.op.startsWith('video_')).map(v=>v.op),['video_init','video_chunk','video_finish','video_output']);
  assert(calls.findIndex(v=>v.op==='video_output')<calls.findIndex(v=>v.op==='publish'),'the video is ready before the post is published');
  assert.equal(calls.find(v=>v.op==='publish').video.mediaId,'video123');
  assert.equal(clip.video.mediaId,'video123');assert.equal(clip.status,'published');
  const fstate={posts:[vp],publications:[]};
  const failed=createWeibo({state:()=>fstate,persist:()=>{},retryDelay:1,videos:{ensure:async()=>{throw Error('download failed');}},transport:async()=>({loggedIn:true,uid:'123',name:'Test'})});
  const broken=failed.queue(vp.account,vp.id);await idle(fstate);
  assert.equal(broken.status,'failed');assert.equal(broken.message,'download failed');
   // One-click cleanup removes every intermediate video file and forgets the local copies.
  const {createVideos}=require('../backend/videos');
  const vstate={posts:[{account:'x:a',id:'1',video:{status:'ready'}}]};
  fs.mkdirSync(path.join(temp,'data/videos/abc'),{recursive:true});fs.writeFileSync(path.join(temp,'data/videos/abc/video.mp4'),'12345');
  fs.mkdirSync(path.join(temp,'data/video-test'),{recursive:true});fs.writeFileSync(path.join(temp,'data/video-test/x.mp4'),'123');
  const cleaner=createVideos({state:()=>vstate,persist:()=>{},root:temp});
  assert.equal(cleaner.usage(),8);assert.equal(cleaner.cleanup(),8);assert.equal(cleaner.usage(),0);
  assert(!fs.existsSync(path.join(temp,'data/videos')));assert.equal(vstate.posts[0].video,undefined);
  // TikTok: the watermark-free original comes from tiktokio; yt-dlp is only used when that site fails.
  const page=html=>({ok:true,status:200,body:[Buffer.from(html)]});
  const links='<a href="https://de1.tiktokio.com/download?token=sd&#38;p=1" class="download-btn">Download without watermark</a><a href="https://de1.tiktokio.com/download?token=hd&#38;p=1" class="download-btn">Download without watermark (HD)</a><a href="https://de1.tiktokio.com/download?token=wm" class="download-btn">Download watermark</a>';
  const videoBody={ok:true,status:200,headers:new Headers({'content-length':'4'}),body:(async function*(){yield Buffer.from('mp4!');})()};
  const fakeRunner=log=>async(cmd,args)=>{log.push([path.basename(cmd),args]);
    if(path.basename(cmd)==='ffprobe')return JSON.stringify({format:{duration:'19',size:'100'},streams:[{codec_type:'video',width:1080,height:1920},{codec_type:'audio'}]});
    if(path.basename(cmd)==='yt-dlp'){const out=args[args.indexOf('--output')+1].replace('%(ext)s','mp4');fs.writeFileSync(out,'yt');return out;}
    if(path.basename(cmd)==='ffmpeg')fs.writeFileSync(args.at(-1),'out');return '';};
  const tk={account:'x:a',id:'tk',url:'https://x.com/a/status/1',media:'外链',caption:'Clip https://vt.tiktok.com/ZSsEdkcng/',assets:[]};
  let vcalls=[],fetched=[];
  const viaSite=createVideos({state:()=>({posts:[tk]}),persist:()=>{},root:temp,runner:fakeRunner(vcalls),fetcher:async(url,opt)=>{fetched.push([url,opt?.body]);return url.includes('api-tik')?page(links):videoBody;}});
  await viaSite.ensure(tk);
  assert.equal(tk.video.status,'ready');assert.match(fetched[0][1],/vt\.tiktok\.com/);assert.equal(fetched[1][0],'https://de1.tiktokio.com/download?token=hd&p=1','the HD original is chosen, never the watermarked copy');
  assert(!vcalls.some(c=>c[0]==='yt-dlp'));assert(vcalls.find(c=>c[0]==='ffmpeg')[1].some(a=>String(a).includes('min(iw,1080)')),'originals are scaled to 1080p for Weibo');
  vcalls=[];const tk2={...tk,id:'tk2'};
  const siteDown=createVideos({state:()=>({posts:[tk2]}),persist:()=>{},root:temp,runner:fakeRunner(vcalls),fetcher:async()=>({ok:false,status:503,text:async()=>'busy'})});
  await siteDown.ensure(tk2);
  assert.equal(tk2.video.status,'ready');assert(vcalls.some(c=>c[0]==='yt-dlp'),'falls back to yt-dlp when tiktokio fails');
  const tk3={...tk,id:'tk3'};
  // The 4K switch: originals keep their resolution, and flipping it only re-queues videos whose size would change.
  const fourK={posts:[{...tk,id:'tk4'}],video4k:true},log4k=[];
  const big=log=>async(cmd,args)=>{const r=await fakeRunner(log)(cmd,args);return path.basename(cmd)==='ffprobe'&&args.includes('v:0')?JSON.stringify({streams:[{width:2160,height:3840}]}):r;};
  const keep=createVideos({state:()=>fourK,persist:()=>{},root:temp,runner:big(log4k),fetcher:async url=>url.includes('api-tik')?page(links):{...videoBody,body:(async function*(){yield Buffer.from('mp4!');})()}});
  await keep.ensure(fourK.posts[0]);
  assert.equal(fourK.posts[0].video.quality,'original');assert(!log4k.find(c=>c[0]==='ffmpeg')[1].some(a=>String(a).includes('min(iw,1080)')),'4K keeps the original resolution');
  const shrunk={...tk,id:'s1',video:{status:'ready',quality:'1080',capped:true,width:1080,height:1920}},small={...tk,id:'s2',video:{status:'ready',quality:'1080',capped:false,width:720,height:1280}},legacy={...tk,id:'s3',video:{status:'ready',width:1080,height:1920}};
  const tuned={posts:[shrunk,small,legacy],video4k:true};
  createVideos({state:()=>tuned,persist:()=>{},root:temp}).retune();
  assert.equal(shrunk.video.status,'stale');assert.equal(small.video.status,'ready');assert.equal(legacy.video.status,'ready');
  const full={...tk,id:'s4',video:{status:'ready',quality:'original',capped:false,width:2160,height:3840}},tuned2={posts:[full],video4k:false};
  createVideos({state:()=>tuned2,persist:()=>{},root:temp}).retune();
  assert.equal(full.video.status,'stale','switching back to 1080p re-queues 4K files');
  const offsiteCalls=[],offsiteFetched=[];
  const offsite=createVideos({state:()=>({posts:[tk3]}),persist:()=>{},root:temp,runner:fakeRunner(offsiteCalls),fetcher:async url=>{offsiteFetched.push(url);return url.includes('api-tik')?page('<a href="https://evil.test/x.mp4">Download without watermark (HD)</a>'):videoBody;}});
  await offsite.ensure(tk3);
  assert(!offsiteFetched.some(u=>u.includes('evil.test')),'a download address outside tiktokio is never fetched');assert(offsiteCalls.some(c=>c[0]==='yt-dlp'));
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
 // The Weibo window is opened hidden once and then reused, never closed and reopened between jobs.
 const ops=[];
 const apple=async(op,args)=>{ops.push(op);
   if(op==='open'){assert.equal(args[1],'hidden','the Weibo window is always opened hidden');return '77';}
   if(op==='runfile')return 'started';
   if(op==='run'&&args[2].includes('readyState'))return JSON.stringify({origin:'https://weibo.com',ready:'complete'});
   if(op==='run'&&args[2].includes('__weiborepostJobs?.'))return JSON.stringify({done:true,value:{loggedIn:true,uid:'1',name:'T'}});
   return 'ok';};
 const windowed=createWeibo({apple,state:()=>({posts:[]}),persist:()=>{}});
 assert.equal((await windowed.status()).name,'T');
 await new Promise(r=>setTimeout(r,30));
 assert.equal((await windowed.status()).name,'T');
 assert.equal(ops.filter(o=>o==='open').length,1,'one hidden window serves every job');assert(!ops.includes('close'));
 const videoResult=await vm.runInContext('('+page.toString()+')({op:"publish",uid:"123",text:"Clip",pictures:[],video:{mediaId:"video123"}})',context);
 assert.equal(videoResult.status,'published');assert.equal(JSON.parse(submitted.options.body.get('media')).media_id,'video123');assert(!submitted.options.body.has('pic_id'));
 console.log('微博：原文＋链接、图文和视频参数、TikTok 链接不误判视频、TikTok 经 tiktokio 取无水印原片（失败退回原方式）、1080p／4K 开关、视频准备及上传顺序、下载失败禁止发布、直接转发和编辑转发进入后台发送队列、发出后删除之前失败的记录、按先后逐条发送、发送中可取消、结果提醒、发布幂等、账号切换拦截、回执不明先在微博主页核对、找不到时可选已发出或重试、一键清理视频文件、微博窗口隐藏并复用、凭据隔离：通过');
})().catch(e=>{console.error(e);process.exitCode=1;});
