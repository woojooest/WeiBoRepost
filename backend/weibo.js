'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const Media=require('../web/media');
const page=require('../native/weibo-page');
const {needsVideo}=require('./videos');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const key=p=>p.account+'/'+p.id;
const unclear='未收到微博的明确回执，可能没有发出，也可能已经发出。';
const unconfirmed='没在你的微博主页找到这条，可能还在处理，也可能没有发出。确认已发出就点「已发出」，没有就点「重试」。';
function crc32(buffer){let crc=0xffffffff;for(const byte of buffer){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function imageType(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xd8)return 'image/jpeg';
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(bytes.subarray(0,6).toString().match(/^GIF8[79]a$/))return 'image/gif';
  if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')return 'image/webp';
  throw fail('图片格式不支持，请刷新原帖媒体后重试');
}
async function download(value){
  let url=Media.url(value);
  if(!url)throw fail('不支持的图片来源');
  for(let redirect=0;redirect<4;redirect++){
    const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(30000)});
    if([301,302,303,307,308].includes(r.status)){
      await r.body?.cancel();url=Media.url(new URL(r.headers.get('location'),url).href);
      if(!url)throw fail('图片跳转到了不受支持的来源');continue;
    }
    if(!r.ok)throw fail('原图读取失败（HTTP '+r.status+'），请先重新轮询刷新媒体');
    const chunks=[];let size=0;
    for await(const chunk of r.body){size+=chunk.length;if(size>10*1024*1024)throw fail('单张图片超过 10 MB，无法发布');chunks.push(chunk);}
    const bytes=Buffer.concat(chunks);return {bytes,type:imageType(bytes)};
  }
  throw fail('图片跳转次数过多');
}
function createWeibo({apple,state,persist,transport,fetchImage=download,videos,notify,confirmDelay=15000,confirmTries=12,retries=2,retryDelay=5000}){
  let windowId=null,chain=Promise.resolve();
  const resolving = new Set();
  // Every Safari command is serialized, including status checks, to avoid account/window races.
  // The Weibo window stays open but hidden, so sending never shows a window; queued posts keep their media IDs in the service.
  const serial=fn=>{const next=chain.then(fn,fn);chain=next.catch(()=>{});return next;};
  async function ensureWindow(){
    if(windowId){try{await apple('run',[String(windowId),'weibo.com',"JSON.stringify({origin:location.origin})"]);return;}catch{windowId=null;}}
    windowId=Number(await apple('open',['https://weibo.com/','hidden']));
    if(!Number.isInteger(windowId)||windowId<=0){windowId=null;throw fail('无法创建微博连接窗口');}
    for(let i=0;i<24;i++){
      try{const r=JSON.parse(await apple('run',[String(windowId),'weibo.com',"JSON.stringify({origin:location.origin,ready:document.readyState})"]));if(r.origin==='https://weibo.com'&&r.ready!=='loading')return;}catch{}
      await wait(500);
    }
    throw fail('微博页面载入超时，请检查 Safari 登录状态');
  }
  async function browserCall(input){
    await ensureWindow();
    const id=crypto.randomUUID(),folder=fs.mkdtempSync(path.join(os.tmpdir(),'weiborepost-weibo-')),file=path.join(folder,'request.js');
    const script=`(()=>{const jobs=window.__weiborepostJobs||(window.__weiborepostJobs=Object.create(null));const id=${JSON.stringify(id)};jobs[id]={done:false};(${page.toString()})(${JSON.stringify(input)}).then(value=>jobs[id]={done:true,value},e=>jobs[id]={done:true,error:String(e.message||e)});return 'started';})()`;
    try{fs.writeFileSync(file,script,{mode:0o600});await apple('runfile',[String(windowId),'weibo.com',file]);}
    finally{fs.rmSync(folder,{recursive:true,force:true});}
    // Uploading a photo or an 8 MB video chunk can take minutes on a slow connection.
    const limit=['upload','video_chunk'].includes(input.op)?360:130;
    for(let i=0;i<limit;i++){
      await wait(500);
      const r=JSON.parse(await apple('run',[String(windowId),'weibo.com',`JSON.stringify(window.__weiborepostJobs?.[${JSON.stringify(id)}]||{lost:true})`]));
      if(r.lost){windowId=null;throw fail('微博页面中途被刷新，这一步没有完成');}
      if(!r.done)continue;
      await apple('run',[String(windowId),'weibo.com',`delete window.__weiborepostJobs[${JSON.stringify(id)}]; 'ok'`]).catch(()=>{});
      if(r.error)throw fail(r.error);return r.value;
    }
    throw fail('微博操作未在期限内返回，请检查 Safari');
  }
  const call=input=>transport?transport(input):browserCall(input);
  function findPost(account,id){const p=state().posts.find(p=>p.account===account&&p.id===id);if(!p)throw fail('未找到原帖',404);return p;}
  const publications=()=>state().publications??=[];
  // Every state from queued to published holds the post, so it is never sent twice by accident.
  const holding=['queued','preparing','submitting','checking','unconfirmed','published'];
  function existing(postKey,video=false){return publications().find(p=>p.postKey===postKey&&holding.includes(p.status)&&!(video&&p.status==='published'&&!p.video));}
  // The default text credits the source account, e.g. 来源：X @example_creator, then the original link.
  const source=p=>'来源：'+(p.account.startsWith('ig:')?'Instagram':'X')+' @'+p.author+(p.story?' 的快拍':'');
  const defaultText=p=>[p.caption||'',source(p),...(p.story?p.links||[]:[]),p.url].filter(Boolean).join('\n\n');
  function sendable(p){
    const done=existing(key(p),needsVideo(p));
    if(done)throw fail(done.status==='published'?'此原帖已发布到微博，请查看已发布链接':done.status==='unconfirmed'?'此原帖上次发布结果未确认，请先在发布记录里选「已发出」或「重试」':'此原帖已在发送队列中',409);
    if (Media.normalize(p.assets).filter(a => a.type === 'video').length > 1) throw fail('此帖含多个视频，当前微博转发只支持单个视频');
    const images=needsVideo(p)?[]:Media.archived(p).filter(v=>v.type==='image');
    if(images.length>18)throw fail('此帖超过 18 张图片，微博一次最多发 18 张，当前不能完整发布');
    if(!needsVideo(p)&&!images.length&&['图片','轮播'].includes(p.media))throw fail('此帖尚未取得图片，请先重新轮询，防止漏图发布');
    return images;
  }
  const known=()=>publications().map(p=>p.weiboId).filter(Boolean);
  const find=record=>serial(()=>call({op:'find',uid:record.uid,text:record.text,since:record.submittedAt||record.createdAt,known:known()}));
  const found=(record,id)=>Object.assign(record,{status:'published',weiboId:id,url:'https://weibo.com/detail/'+id,message:'发布成功（已在微博主页核对）'});
  // A failed or cancelled send works like a draft: once the post goes out, its earlier failed records are removed.
  const clearDrafts=record=>{
    const list=publications();
    for(let i=list.length-1;i>=0;i--){const v=list[i];if(v!==record&&v.postKey===record.postKey&&['failed','cancelled'].includes(v.status))list.splice(i,1);}
  };
  const settled=record=>{record.finishedAt=Date.now();if(record.status==='published')clearDrafts(record);persist();try{notify?.(record);}catch{}};
  // An accepted post without an id is looked up on the account's own page for a few minutes.
  async function confirm(record){
    record.status='checking';record.message='微博已受理，正在你的微博主页核对是否发出…';persist();
    for(let i=0;i<confirmTries;i++){
      await wait(i?confirmDelay:Math.round(confirmDelay/3));
      try{const hit=await find(record);if(hit?.id){found(record,hit.id);return settled(record);}}catch{}
    }
    record.status='unconfirmed';record.message=unconfirmed;settled(record);
  }
  // Uploads the post's photos, or its video, to the Weibo account that is signed in to Safari.
  async function upload(record,images,downloaded){
    const user=await call({op:'status'});
    if(record.uid&&user.uid!==record.uid)throw Object.assign(fail('Safari 里的微博账号已切换，已停止发送'),{final:true});
    Object.assign(record,{uid:user.uid,name:user.name,pictures:[],video:null});
    if(downloaded){
      const size=fs.statSync(downloaded.path).size,chunkSize=8*1024*1024,count=Math.ceil(size/chunkSize);
      const now=Date.now(),sessionId=crypto.createHash('md5').update(`${now}|${size}|video.mp4|video|${Math.floor(now/1000)}`).digest('hex');
      record.message='正在申请微博视频上传';
      // The upload permit lives in the service's memory only, never in the saved data.
      const upload={...await call({op:'video_init',uid:user.uid,size,count,sessionId}),size,count};
      const handle=fs.openSync(downloaded.path,'r');
      try{for(let index=0;index<count;index++){
        const bytes=Buffer.alloc(Math.min(chunkSize,size-index*chunkSize));fs.readSync(handle,bytes,0,bytes.length,index*chunkSize);
        record.message='正在上传视频 '+Math.round(index/count*100)+'%';
        await call({op:'video_chunk',uid:user.uid,upload,index,start:index*chunkSize,base64:bytes.toString('base64'),md5:crypto.createHash('md5').update(bytes).digest('hex')});
      }}finally{fs.closeSync(handle);}
      await call({op:'video_finish',uid:user.uid,upload});record.message='视频已上传，等待微博处理…';
      for(let i=0;i<90;i++){
        const output=await call({op:'video_output',uid:user.uid,upload});
        if(output.ready){record.video={mediaId:output.mediaId};return;}
        await wait(2000);
      }
      throw fail('微博迟迟没有处理完视频，没有发布，可稍后重新转发');
    }
    let total=0;
    for(let i=0;i<images.length;i++){
      record.message='正在准备图片 '+(i+1)+' / '+images.length;
      const image=await fetchImage(images[i].url);total+=image.bytes.length;
      if(total>40*1024*1024)throw Object.assign(fail('图片总大小超过 40 MB'),{final:true});
      const uploaded=await call({op:'upload',uid:user.uid,base64:image.bytes.toString('base64'),md5:crypto.createHash('md5').update(image.bytes).digest('hex'),crc:crc32(image.bytes)});
      record.pictures.push({pid:uploaded.pid,type:image.type});
    }
  }
  async function send(record){
    const stop=()=>record.status==='cancelled';
    // Nothing is published while media is prepared, so a failed preparation starts over once on its own.
    for(let attempt=1;;attempt++){
      try{
        const p=findPost(record.account,record.postId);
        const images=needsVideo(p)?[]:Media.archived(p).filter(v=>v.type==='image');
        record.status='preparing';record.message=(attempt>1?'第 2 次尝试：':'')+(needsVideo(p)?'正在下载视频':'正在准备图片');persist();
        let downloaded=null;
        if(needsVideo(p)){if(!videos)throw fail('视频下载服务尚未就绪');downloaded=await videos.ensure(p);}
        if(stop())return;
        await serial(()=>upload(record,images,downloaded));
        break;
      }catch(e){
        if(stop())return;
        if(attempt<retries&&!e.final){await wait(retryDelay);if(stop())return;continue;}
        record.status='failed';record.message=e.message;return settled(record);
      }
    }
    if(stop())return;
    record.status='submitting';record.message='正在提交微博';record.submittedAt=Date.now();persist();
    await serial(async()=>{
      try{
        // Recheck the exact target account right before the one step that cannot be repeated safely.
        const user=await call({op:'status'});
        if(user.uid!==record.uid)throw fail('微博账号已切换，已停止发布');
      }catch(e){record.status='failed';record.message=e.message;return;}
      try{Object.assign(record,await call({op:'publish',uid:record.uid,text:record.text,pictures:record.pictures,video:record.video}));}
      catch{record.status='unconfirmed';record.message=unclear;}
    });
    if(record.status==='unconfirmed')return void confirm(record);
    settled(record);
  }
  // One post at a time, oldest first; it keeps going without the page open.
  let draining=false;
  async function drain(){
    if(draining)return;draining=true;
    try{
      for(let record;(record=[...publications()].reverse().find(r=>r.status==='queued'));)await send(record);
    }finally{draining=false;}
  }
  // edited marks text the user wrote; a direct repost sent again takes the current default text.
  function enqueue(p,text,edited){
    const login=state().logins?.weibo;
    const record={id:crypto.randomUUID(),postKey:key(p),account:p.account,postId:p.id,status:'queued',text:text.trim(),edited,
      uid:login?.loggedIn?login.uid:'',name:login?.loggedIn?login.name:'',pictures:[],video:null,createdAt:Date.now(),message:'排队等待发送',url:''};
    publications().unshift(record);persist();void drain();return record;
  }
  return {
    status:()=>serial(async()=>{try{return await call({op:'status'});}catch(e){return {loggedIn:false,message:e.message};}}),
    // What the edit box starts from; nothing is uploaded until the post is queued.
    preview(account,id){
      const p=findPost(account,id);let problem='';
      try{sendable(p);}catch(e){problem=e.message;}
      const video=needsVideo(p);
      return {text:defaultText(p),video,images:video?[]:Media.archived(p).filter(v=>v.type==='image'),
        videoPreview:p.video?.status==='ready'?{url:p.video.url,poster:p.video.poster}:null,user:state().logins?.weibo||null,problem};
    },
    queue(account,id,text){
      const p=findPost(account,id);sendable(p);
      const body=text===undefined?defaultText(p):text;
      if(typeof body!=='string'||!body.trim()||body.length>2000)throw fail('微博文字须为 1 至 2000 个字符');
      return enqueue(p,body,text!==undefined);
    },
    cancel(id){
      const record=publications().find(p=>p.id===id);
      if(!record)throw fail('未找到这条发布记录',404);
      if(!['queued','preparing'].includes(record.status))throw fail(['submitting','checking'].includes(record.status)?'已经提交给微博，不能再取消':'这条已有结果，不能取消',409);
      Object.assign(record,{status:'cancelled',message:'已取消，没有发出',finishedAt:Date.now()});persist();return record;
    },
    // The user settles a post whose outcome could not be confirmed: it went out, or send it again.
    async resolve(id,action){
      const record=publications().find(p=>p.id===id);
      if(!record)throw fail('未找到这条发布记录',404);
      if(resolving.has(id))throw fail('这条发布正在核对，请稍候',409);
      if(record.status!=='unconfirmed')throw fail('这条发布已有结果，无需处理',409);
      if(action==='published'){
        resolving.add(id);
        let hit=null;try{hit=await find(record);}catch{}finally{resolving.delete(id);}
        if(hit?.id)found(record,hit.id);
        else Object.assign(record,{status:'published',message:'已确认发出',url:'https://weibo.com/u/'+record.uid});
        clearDrafts(record);persist();return record;
      }
      if(action!=='retry')throw fail('未知操作');
      Object.assign(record,{status:'failed',message:'没有发出，已重新加入发送队列'});
      const slash=record.postKey.indexOf('/');
      const p=findPost(record.postKey.slice(0,slash),record.postKey.slice(slash+1));
      return enqueue(p,record.edited?record.text:defaultText(p),!!record.edited);
    },
    resume:()=>void drain(),
    busy:()=>publications().some(r=>['queued','preparing','submitting','checking'].includes(r.status)),
  };
}
module.exports={createWeibo,crc32,imageType,download};
