'use strict';
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
// A random 1–2 s pause after every action that reaches the site, so reading paces like a person browsing.
const pace = () => wait(1000 + Math.random()*1000);
const paced = ['navigate','scroll','igmedia','igstories'];
// Instagram image addresses are signed and stop working at their `oe` time (hex seconds), about four days out.
const expiresAt = assets => Math.min(...assets.map(a => {
  try { const oe=new URL(a.url||a.poster).searchParams.get('oe'); return oe ? parseInt(oe,16)*1000 : Infinity; } catch { return 0; }
}));
async function scanAccount(account, state, native) {
  const source=Monitor.profile(account);
  const windowId=await native('open',{url:source});
  await pace();
  const call=async(op,args={})=>{const r=await native(op,{window:windowId,...args});if(paced.includes(op))await pace();return r;};
  // X and Instagram render posts a few seconds after load; slow networks can take much longer.
  const read=async(expected,detail=false,tries=detail?14:36)=>{
    let fallback, settle=0;
    for(let i=0;i<tries;i++) {
      await wait(i===0 ? 450 : 650);
      const raw=await call('read');
      if (!raw || raw==='missing value') continue;
      const page=JSON.parse(raw);
      if (page.error) throw Error(page.error);
      if (page.path?.replace(/\/$/,'').toLowerCase()!==expected.replace(/\/$/,'').toLowerCase()) continue;
      if (page.ready && (!detail || page.detail)) {
        // Give media that is still loading a few more seconds, then take the page as it is.
        if(!detail && page.loading && settle++<8){fallback=page;continue;}
        if(!detail || page.detail.assets?.length)return page;
        // Instagram can render the timestamp before its media; retain metadata while waiting.
        fallback=page;
      }
    }
    if(fallback)return fallback;
    throw Object.assign(Error('页面等了很久仍没有加载出帖子，可能是网络较慢或页面出错，可稍后手动重试。'),{timeout:true});
  };
  // One automatic reload when the profile never renders: a stuck timeline usually loads on the second try.
  const readProfile=async path=>{
    try {return await read(path);}
    catch(e) {if(!e.timeout)throw e;await call('navigate',{url:source});return read(path);}
  };
  try {
    const path=new URL(source).pathname, first=!account.frontier.length;
    let page=await readProfile(path);
    const items=new Map(), previous=new Set(account.frontier);
    const front=[];
    let covered=first || !!page.empty;
    for(let step=0;step<(first ? 1 : 9);step++) {
      for (const p of page.items) {
        if (!items.has(p.id)) items.set(p.id,p);
        if (!p.pinned && !front.includes(p.id) && front.length<18) front.push(p.id);
        if (!p.pinned && previous.has(p.id)) covered=true;
      }
      if (covered) break;
      if (step===8) break;
      await call('scroll');
      // X loads the next posts a few seconds after scrolling; wait for them instead of reading too early.
      let next;
      for (let t=0;t<6;t++) {
        await wait(t ? 800 : 1000);
        next=await read(path);
        if (next.bottom || next.items.some(p=>!items.has(p.id))) break;
      }
      if(page.bottom && next.bottom && next.items.every(p=>items.has(p.id))) break;
      page=next;
    }
    let detailMissing=0;
    if (account.platform==='ig') {
      const existing=new Map(state.posts.filter(p=>p.account===account.id).map(p=>[p.id,p]));
      for (const p of items.values()) {
        const old=existing.get(p.id);
        // A post already read in full is not fetched again, pinned or not, until its image addresses are a day from expiring.
        if (old?.date && typeof old.caption==='string' && old.assetsVersion===4 && old.assets?.length && expiresAt(old.assets)-Date.now()>86400000) {
          p.date=old.date;p.caption=old.caption;p.media=old.media;p.assets=old.assets;p.assetsCheckedAt=old.assetsCheckedAt;p.assetsVersion=old.assetsVersion;continue;
        }
        // The post API, called from the profile page, returns every carousel page without opening the post.
        // Opening many post pages in a row makes Instagram bounce them back to its home page.
        try {
          const full=await call('igmedia',{shortcode:p.id});
          if(full.assets.length){
            Object.assign(p,{assets:full.assets,caption:p.caption||full.caption,date:p.date||full.date,assetsCheckedAt:Date.now(),assetsVersion:4},full.assets.length>1?{media:'轮播'}:{});
            continue;
          }
        } catch {}
        // Fallback: the post page shows the date and caption, but only the carousel pages near the current one.
        try {
          await call('navigate',{url:p.url});
          const post=await read(new URL(p.url).pathname,true);
          Object.assign(p,{...post.detail,assets:post.detail.assets?.length?post.detail.assets:p.assets});
        } catch {detailMissing++;}
      }
    }
    // Stories last 24 hours and are not on the profile grid; read them from the stories page each run.
    let stories=0, storyMissed=false;
    if (account.platform==='ig') {
      try {
        await call('navigate',{url:'https://www.instagram.com/stories/'+account.handle+'/'});
        await wait(2000);
        for (const s of await call('igstories',{handle:account.handle})) {
          const id='story-'+s.pk;
          items.set(id,{id,author:account.handle,url:'https://www.instagram.com/stories/'+account.handle+'/'+s.pk+'/',date:s.date,caption:'',
            media:'快拍',story:true,endsAt:s.endsAt,links:s.links,tags:[],assets:s.assets,assetsCheckedAt:Date.now(),assetsVersion:4});
          stories++;
        }
      } catch {storyMissed=true;}
    }
    const warning=[];
    if (storyMissed) warning.push('快拍未能读取，下次轮询会再试');
    if (!covered) warning.push('本轮未追溯到上次记录，期间可能有遗漏');
    if (detailMissing) warning.push(detailMissing+' 条详情未载入，已保留原帖链接');
    return {items:[...items.values()],front,covered,stories,warning:warning.join('；'),baseline:first,name:page.name||''};
  } finally {try {await call('close');} catch {}}
}
