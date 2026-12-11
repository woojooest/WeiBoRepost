'use strict';
// Runs inside the dedicated weibo.com Safari window. Session credentials never leave Safari.
async function weiboPage(input) {
  if (location.origin !== 'https://weibo.com') throw Error('请先在 Safari 登录 weibo.com');
  async function get(url,options={}) {
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),options.timeout||25000);
    try {
      const response=await fetch(url,{credentials:'include',redirect:'error',...options,signal:controller.signal});
      if(!response.ok)throw Error('微博接口 HTTP '+response.status);
      const raw=await response.text();
      try{return JSON.parse(raw);}catch{throw Error('微博接口未返回有效数据，请在 Safari 检查登录或验证提示');}
    } finally {clearTimeout(timer);}
  }
  async function account() {
    const app=document.querySelector?.('#app')?.__vue_app__;
    const stored=app?.config?.globalProperties?.$store?.state?.config?.config;
    let data=stored||{},uid=String(data.uid||data.user?.id||'');
    if(!/^\d+$/.test(uid)||uid==='0'){
      const cfg=await get('/ajax/config/get_config');data=cfg.data||{};uid=String(data.uid||data.user?.id||'');
    }
    if(!/^\d+$/.test(uid) || uid==='0')throw Error('微博未登录，请在 Safari 登录后重新检测');
    let name=data.user?.screen_name||'';
    if(!name){const info=await get('/ajax/profile/info?uid='+uid);name=info.data?.user?.screen_name||'';}
    return {uid,name:name||uid};
  }
  const user=await account();
  if(input.op==='status')return {loggedIn:true,...user};
  if(user.uid!==input.uid)throw Error('Safari 微博账号已切换，请关闭弹窗后重新准备');
  const checked=result=>{if(result.error||result.error_code||Number(result.ok)===0)throw Error(String(result.error||result.msg||result.message||result.error_code).slice(0,220));return result;};
  if(input.op==='video_init'){
    const boundary='2067456weiboPro'+Date.now();
    const form='--'+boundary+'\r\nContent-Disposition: form-data; name="biz_file"\r\n\r\n'+JSON.stringify({mediaprops:JSON.stringify({screenshot:1})})+'\r\n--'+boundary+'--\r\n';
    const params=new URLSearchParams({source:'339644097',size:String(input.size),name:'video.mp4',type:'video',client:'web',session_id:input.sessionId});
    const r=checked(await get('https://fileplatform.api.weibo.com/2/fileplatform/init.json?'+params,{method:'POST',headers:{'Content-Type':'multipart/mixed; boundary='+boundary},body:form}));
    if(!r.upload_id||!r.media_id||!r.auth)throw Error('微博未返回视频上传许可，请在 Safari 检查账号是否需要实名认证');
    // The upload permit goes back to the service, so a reloaded or reopened Weibo window can carry on.
    return {uploadId:String(r.upload_id),mediaId:String(r.media_id),auth:r.auth};
  }
  if(['video_chunk','video_finish','video_output'].includes(input.op)){
    const v=input.upload;if(!v?.uploadId||!v.mediaId||!v.auth)throw Error('缺少微博视频上传许可');
    if(input.op==='video_chunk'){
      const bytes=Uint8Array.from(atob(input.base64),c=>c.charCodeAt(0));
      const params=new URLSearchParams({source:'339644097',upload_id:v.uploadId,media_id:v.mediaId,upload_protocol:'binary',type:'video',client:'web',check:input.md5,index:String(input.index),size:String(bytes.length),start_loc:String(input.start),count:String(v.count)});
      checked(await get('https://up.video.weibocdn.com/2/fileplatform/upload.json?'+params,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Up-Auth':v.auth},body:bytes,timeout:150000}));
      return {uploaded:true};
    }
    if(input.op==='video_finish'){
      const form=new URLSearchParams({source:'339644097',upload_id:v.uploadId,media_id:v.mediaId,upload_protocol:'binary',count:String(v.count),action:'finish',size:String(v.size),client:'web',status:''});
      checked(await get('https://fileplatform.api.weibo.com/2/fileplatform/check.json',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','X-Up-Auth':v.auth},body:form}));
      return {finished:true};
    }
    const result=checked(await get('/ajax/multimedia/output?'+new URLSearchParams({source:'339644097',ids:v.mediaId,labels:'screenshot'})));
    const data=result.data||{};
    if(!Object.keys(data).length)return {ready:false};
    return {ready:true,mediaId:v.mediaId};
  }
  if(input.op==='upload') {
    const bytes=Uint8Array.from(atob(input.base64),c=>c.charCodeAt(0));
    const params=new URLSearchParams({file_source:'1',cs:String(input.crc),ent:'miniblog',appid:'339644097',uid:user.uid,raw_md5:input.md5,ori:'1',mpos:'1',nick:user.name,pri:'0',request_id:String(Date.now()),file_size:String(bytes.length)});
    const result=await get('https://picupload.weibo.com/interface/upload.php?'+params,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes,timeout:150000});
    const pid=result.pic?.pid||result.data?.pic?.pid;
    if(!pid || !/^[a-zA-Z0-9_-]+$/.test(pid))throw Error('图片上传失败：'+String(result.msg||result.message||result.code||'未取得图片 ID').slice(0,180));
    return {pid};
  }
  if(input.op==='publish') {
    const token=document.cookie.split(';').map(v=>v.trim()).find(v=>v.startsWith('XSRF-TOKEN='))?.slice(11);
    if(!token)throw Error('微博发布凭据尚未就绪，请重新检测登录');
    const video=input.video?{titles:[{title:'',default:'true'}],covers:[{url:''}],free_duration:{start:0,end:30},type:'video',media_id:input.video.mediaId,resource:{video_down:1},homemade:{channel_ids:[''],type:0},approval_reprint:'1'}:null;
    const form=new URLSearchParams({content:input.text,visible:'0',vote:'',media:video?JSON.stringify(video):'',...(!video?{pic_id:JSON.stringify(input.pictures.map(p=>({type:p.type,pid:p.pid})))}:{})});
    let result;
    try {
      result=await get('/ajax/statuses/update',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','X-Requested-With':'XMLHttpRequest','X-XSRF-TOKEN':decodeURIComponent(token)},body:form});
    } catch {return {status:'unconfirmed',message:'未收到微博的明确回执，可能没有发出，也可能已经发出。'};}
    if(Number(result.ok)!==1)return {status:'failed',message:String(result.msg||result.message||'微博拒绝发布，请查看 Safari 是否需要验证').slice(0,240)};
    const p=result.data||{},id=String(p.idstr||p.id||p.mid||'');
    // Video posts are often accepted without an id while Weibo processes the video.
    if(!/^\d+$/.test(id))return {status:'unconfirmed',message:'微博接受了请求，但没有返回帖子编号。'};
    return {status:'published',weiboId:id,url:'https://weibo.com/detail/'+id,message:'发布成功'};
  }
  // Looks for a just-submitted post among the account's own latest posts. Weibo shortens links, so
  // the text is compared without links and the original links are checked through url_struct.
  if(input.op==='find') {
    // Weibo appends invisible zero-width spaces to the text and may wrap links in weibo.cn/sinaurl?toasturl=.
    const strip=s=>String(s||'').replace(/https?:\/\/\S+/g,'').replace(/[\s\u200b-\u200d\ufeff]+/g,'');
    const unwrap=u=>{try{const x=new URL(u);return x.hostname==='weibo.cn'&&x.searchParams.get('toasturl')||u;}catch{return u;}};
    const want=strip(input.text),links=String(input.text).match(/https?:\/\/\S+/g)||[];
    if(!want)return {id:''};
    const r=await get('/ajax/statuses/mymblog?uid='+user.uid+'&page=1&feature=0');
    const hit=(r.data?.list||[]).find(s=>{
      const id=String(s.idstr||s.id||'');
      if(!/^\d+$/.test(id)||(input.known||[]).includes(id)||!(Date.parse(s.created_at)>=input.since-60000))return false;
      const got=strip(s.text_raw||s.text);
      if(!(got===want||(s.isLongText&&got.length>=30&&want.startsWith(got.replace(/(…|\.\.\.)?(展开)?$/,'').slice(0,-1)))))return false;
      const originals=(s.url_struct||[]).flatMap(u=>[u.ori_url,u.long_url]).filter(Boolean).map(unwrap);
      return !originals.length||links.every(l=>originals.includes(l));
    });
    return {id:hit?String(hit.idstr||hit.id):''};
  }
  throw Error('未知微博操作');
}
module.exports=weiboPage;
