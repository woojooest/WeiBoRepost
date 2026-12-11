'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {pipeline}=require('node:stream/promises');
const Media=require('../web/media');
const fail=message=>Object.assign(Error(message),{status:400});
const cacheId=p=>crypto.createHash('sha256').update(p.account+'/'+p.id).digest('hex').slice(0,32);
function sourceURL(value){
  try{
    const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port)return '';
    const h=u.hostname.toLowerCase();
    if((h==='tiktok.com'||h.endsWith('.tiktok.com'))&&(/\/video\/\d+/.test(u.pathname)||['vt.tiktok.com','vm.tiktok.com'].includes(h)))return u.href;
    if(['x.com','www.x.com','twitter.com','www.twitter.com'].includes(h)&&/^\/[\w]+\/status\/\d+\/?$/.test(u.pathname))return u.href;
    if(['www.instagram.com','instagram.com'].includes(h)&&/^\/(?:[\w.]+\/)?(?:p|reel)\/[\w-]+\/?$/.test(u.pathname))return u.href;
    if(Media.url(u.href)&&/\.mp4(?:$|\?)/i.test(u.href))return u.href;
  }catch{}
  return '';
}
function sources(p){
  const textURLs=(String(p.caption||'').match(/https:\/\/[^\s<>]+/g)||[]).map(v=>v.replace(/[),，。]+$/,''));
  const refs=[p.out,...(p.links||[]),...textURLs].map(sourceURL).filter(Boolean);
  const tiktok=refs.filter(v=>new URL(v).hostname.endsWith('tiktok.com'));
  const direct=(p.assets||[]).filter(a=>a.type==='video').map(a=>sourceURL(a.url)).filter(Boolean);
  return [...new Set([...tiktok,sourceURL(p.url),...refs,...direct].filter(Boolean))];
}
const needsVideo=Media.isVideo;
function binary(name){const env={ 'yt-dlp':'YTDLP_BIN',ffmpeg:'FFMPEG_BIN',ffprobe:'FFPROBE_BIN'}[name];return process.env[env]||(['/opt/homebrew/bin/','/usr/local/bin/'].map(p=>p+name).find(p=>fs.existsSync(p)))||name;}
function run(command,args,{timeout=300000}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});let stdout='',stderr='',settled=false;
    const timer=setTimeout(()=>{child.kill('SIGKILL');finish(fail('视频处理超时，请稍后重试'));},timeout);
    const finish=(err,value)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(value);};
    child.stdout.on('data',d=>{stdout=(stdout+d).slice(-64000);});child.stderr.on('data',d=>{stderr=(stderr+d).slice(-12000);});
    child.on('error',e=>finish(fail(e.code==='ENOENT'?'未安装 '+command:e.message)));
    child.on('close',code=>finish(code?fail(stderr.replace(/https?:\/\/\S+/g,'[视频地址]').slice(-800)||'视频处理失败'):null,stdout));
  });
}
// tiktokio.com returns the creator's original upload without the TikTok watermark (often 4K, ~90 Mbps),
// far sharper than the re-encoded 1080p stream yt-dlp can reach. Its page calls this endpoint and lists the links.
const TIKTOKIO='https://tiktokio.com/api-tik/html',BROWSER='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const MAX_ORIGINAL=1024*1024*1024;
async function tiktokioLink(fetcher,url){
  const r=await fetcher(TIKTOKIO,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','User-Agent':BROWSER,Origin:'https://tiktokio.com',Referer:'https://tiktokio.com/'},body:JSON.stringify({vid:url,prefix:'tiktokio.com'}),signal:AbortSignal.timeout(60000)});
  if(!r.ok)throw fail('tiktokio 暂时不可用（'+r.status+'）');
  const chunks=[];
  let received=0;
  for await(const chunk of r.body){
    received+=chunk.length;
    if(received>1024*1024)throw fail('下载服务返回的数据过大');
    chunks.push(Buffer.from(chunk));
  }
  const html=Buffer.concat(chunks).toString('utf8');
  const links=[...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m=>({href:m[1].replace(/&#38;|&amp;/g,'&'),label:m[2].trim()}));
  const pick=links.find(l=>l.label==='Download without watermark (HD)')||links.find(l=>l.label==='Download without watermark');
  if(!pick)throw fail(html.match(/class="tk-error">([^<]+)/)?.[1]?.trim()||'tiktokio 没有返回无水印视频');
  const u=new URL(pick.href);
  if(u.protocol!=='https:'||u.username||u.password||u.port||!(u.hostname==='tiktokio.com'||u.hostname.endsWith('.tiktokio.com')))throw fail('tiktokio 返回了意外的下载地址');
  return u.href;
}
async function save(fetcher,url,target){
  const r=await fetcher(url,{redirect:'error',headers:{'User-Agent':BROWSER,Referer:'https://tiktokio.com/'},signal:AbortSignal.timeout(600000)});
  if(!r.ok||!r.body)throw fail('原视频下载失败（'+r.status+'）');
  if(Number(r.headers.get('content-length'))>MAX_ORIGINAL)throw fail('原视频超过 1 GB，当前无法处理');
  let bytes=0;
  await pipeline(r.body,async function* (source){
    for await(const chunk of source){
      bytes+=chunk.length;
      if(bytes>MAX_ORIGINAL)throw fail('原视频超过 1 GB，当前无法处理');
      yield chunk;
    }
  },fs.createWriteStream(target,{mode:0o600}));
  if(!bytes)throw fail('原视频为空');
}
function createVideos({state,persist,root,dataDir=path.join(root,'data'),runner=run,resolveSource,fetcher=fetch}){
  const base=path.join(dataDir,'videos'),pending=new Map();let chain=Promise.resolve();
  const paths=id=>({video:path.join(base,id,'video.mp4'),poster:path.join(base,id,'poster.jpg')});
  // 1080p by default (what Weibo plays back); the 4K switch keeps the original resolution.
  const quality=()=>state().video4k?'original':'1080';
  const stale=(v,q=quality())=>v?.status==='ready'&&(q==='original'?!!v.capped:(v.quality==='original'&&Math.min(v.width,v.height)>1080));
  // After the switch flips, only videos whose resolution would actually change need downloading again.
  function retune(){
    for(const p of state().posts)if(stale(p.video))p.video={id:p.video.id,status:'stale',message:'清晰度设置已改，点「下载视频」按新设置重新下载',updatedAt:Date.now()};
  }
  function find(account,id){const p=state().posts.find(v=>v.account===account&&v.id===id);if(!p)throw fail('未找到原帖');return p;}
  function ensure(p,{force=false}={}){
    const id=cacheId(p),file=paths(id);
    if(!force&&p.video?.status==='ready'&&fs.existsSync(file.video))return Promise.resolve({...p.video,path:file.video});
    if(pending.has(id))return pending.get(id);
    p.video={id,status:'downloading',message:'正在解析并下载原视频',updatedAt:Date.now()};persist();
    const task=chain.then(async()=>{
      const dir=path.dirname(file.video);fs.mkdirSync(dir,{recursive:true,mode:0o700});
      let lastError,source,local;const attempts=[];
      try{
        let candidates=sources(p);
        // An authenticated Instagram page can supply fresh signed URLs without exporting cookies.
        if(resolveSource&&p.account.startsWith('ig:')){
          try{const more=await resolveSource(p);if(more.length>1)throw Object.assign(fail('此帖含多个视频，当前请分别处理，未自动丢弃其他视频'),{multipleVideos:true});candidates=[...more.map(sourceURL).filter(Boolean),...candidates];}catch(e){if(e.multipleVideos)throw e;}
        }
        for(const candidate of [...new Set(candidates)]){
          if(new URL(candidate).hostname.endsWith('tiktok.com')){
            try{
              p.video.message='正在下载无水印原视频';persist();
              const target=path.join(dir,'source.mp4');
              await save(fetcher,await tiktokioLink(fetcher,candidate),target);
              local=target;source=candidate;break;
            }catch(e){attempts.push({host:'tiktokio.com',error:e.message});}
          }
          try{
            p.video.message='正在下载视频';persist();
            const output=await runner(binary('yt-dlp'),['--ignore-config','--no-playlist','--playlist-items','1','--no-warnings','--no-progress','--socket-timeout','15','--retries','1','--fragment-retries','1','--max-filesize','200M','--format','bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best','--merge-output-format','mp4','--write-info-json','--print','after_move:filepath','--referer',p.url,'--output',path.join(dir,'source.%(ext)s'),'--',candidate]);
            const target=output.trim().split('\n').at(-1);
            if(!target||!path.resolve(target).startsWith(path.resolve(dir)+path.sep)||!fs.existsSync(target))throw fail('未取得下载文件');
            if(fs.statSync(target).size>200*1024*1024)throw fail('视频超过 200 MB，当前无法处理');
            local=target;source=candidate;break;
          }catch(e){lastError=e;attempts.push({host:new URL(candidate).hostname,error:e.message});}
        }
        if(!local)throw lastError||fail('此帖没有可下载的视频地址');
        p.video.message='正在转为兼容的 MP4';persist();
        const q=quality(),original=JSON.parse(await runner(binary('ffprobe'),['-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,mpegts,avi,flv','-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',local])).streams?.[0]||{};
        const capped=q==='1080'&&Math.min(original.width,original.height)>1080;
        const scale=q==='1080'?['-vf',"scale='if(lt(iw,ih),min(iw,1080),-2)':'if(lt(iw,ih),-2,min(ih,1080))'"]:[];
        await runner(binary('ffmpeg'),['-hide_banner','-loglevel','error','-y','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,mpegts,avi,flv','-i',local,'-map','0:v:0','-map','0:a:0?',...scale,'-c:v','libx264','-preset','fast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k','-movflags','+faststart',file.video]);
        const info=JSON.parse(await runner(binary('ffprobe'),['-v','error','-show_entries','format=duration,size:stream=codec_type,codec_name,width,height','-of','json',file.video]));
        const video=info.streams?.find(s=>s.codec_type==='video');
        if(!video||!Number(info.format?.duration))throw fail('下载内容不是有效视频');
        if(Number(info.format.size)>300*1024*1024)throw fail('转换后视频超过 300 MB');
        await runner(binary('ffmpeg'),['-hide_banner','-loglevel','error','-y','-i',file.video,'-frames:v','1','-vf','scale=640:-2',file.poster]);
        p.video={id,status:'ready',message:'视频已下载，可预览和发布',url:'/media/videos/'+id+'/video.mp4',poster:'/media/videos/'+id+'/poster.jpg',bytes:Number(info.format.size),duration:Number(info.format.duration),width:video.width,height:video.height,hasAudio:info.streams.some(s=>s.codec_type==='audio'),source,quality:q,capped,updatedAt:Date.now()};
        if(stale(p.video))retune(); // the switch flipped while this one was downloading
        for(const name of fs.readdirSync(dir))if(name.startsWith('source.'))fs.rmSync(path.join(dir,name),{force:true});
        persist();return {...p.video,path:file.video};
      }catch(e){p.video={id,status:'failed',message:attempts[0]?.error||e.message,attempts,updatedAt:Date.now()};persist();throw e;}
    });
    chain=task.catch(()=>{});pending.set(id,task);void task.finally(()=>pending.delete(id)).catch(()=>{});return task;
  }
  // Everything under these folders is a re-downloadable intermediate file, never the only copy of anything.
  const folders=['videos','video-test','video-debug'].map(name=>path.join(dataDir,name));
  function size(target){
    let total=0;
    for(const entry of fs.readdirSync(target,{withFileTypes:true})){const child=path.join(target,entry.name);total+=entry.isDirectory()?size(child):fs.statSync(child).size;}
    return total;
  }
  const usage=()=>folders.filter(f=>fs.existsSync(f)).reduce((sum,f)=>sum+size(f),0);
  function cleanup(){
    if(pending.size)throw fail('有视频正在下载，请等它完成后再清理');
    const freed=usage();
    for(const folder of folders)fs.rmSync(folder,{recursive:true,force:true});
    for(const p of state().posts)delete p.video;
    persist();return freed;
  }
  return {ensure,needsVideo,find,paths,usage,cleanup,retune,queue(p,options){void ensure(p,options).catch(()=>{});return p.video;},prepare(account,id){const p=find(account,id);if(!needsVideo(p))throw fail('此帖没有识别到视频');return this.queue(p,{force:p.video?.status==='failed'});}};
}
module.exports={createVideos,needsVideo,sourceURL,sources,cacheId};
