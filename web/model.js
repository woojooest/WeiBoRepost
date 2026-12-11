'use strict';
const Monitor = (() => {
  const platforms = {x:'X',ig:'Instagram'};
  const profile = a => (a.platform === 'x' ? 'https://x.com/' : 'https://www.instagram.com/') + a.handle + '/';
  const uid = (p,h) => p + ':' + h.toLowerCase();
  function normalize(platform, input, tag='') {
    if (!Object.hasOwn(platforms,platform)) throw Error('请选择平台');
    let handle = input.trim();
    if (/^https?:\/\//i.test(handle)) {
      const u = new URL(handle);
      const domains = platform==='ig' ? ['www.instagram.com','instagram.com'] : ['www.x.com','x.com','twitter.com','www.twitter.com'];
      if (!domains.includes(u.hostname) || !/^\/[\w.]+\/?$/.test(u.pathname)) throw Error('请输入该平台的账号主页地址');
      handle = u.pathname.split('/')[1];
    }
    handle = handle.replace(/^@/,'');
    if (!(platform==='x' ? /^[a-zA-Z0-9_]{1,15}$/ : /^[a-zA-Z0-9._]{1,30}$/).test(handle)) throw Error('账号名称格式有误');
    const filter = platform==='x' ? tag.trim().replace(/^#/,'') : '';
    if (filter && !/^[\p{L}\p{N}_]+$/u.test(filter)) throw Error('请输入一个完整的话题标签');
    return {id:uid(platform,handle),platform,handle,tag:filter,enabled:true,frontier:[],last:0,error:''};
  }
  // A fresh install starts empty: accounts are added in the workspace.
  function seed() {
    return {version:1,accounts:[],posts:[],runs:[],interval:120,auto:true,video4k:false,next:Date.now()+7200000};
  }
  function accepts(a,p) {
    if (String(p.author).toLowerCase()!==a.handle.toLowerCase()) return false;
    if (!a.tag) return true;
    const word = '#' + a.tag.toLowerCase();
    const matches = p.caption.match(/#[\p{L}\p{N}_]+/gu)||[];
    return [...p.tags,...matches].some(t=>t.toLowerCase()===word);
  }
  function merge(state,a,items) {
    let added=0;
    for (const p of items) {
      if (!accepts(a,p)) continue;
      const existing=state.posts.find(v=>v.account===a.id && v.id===p.id);
      if (!existing) {state.posts.push({...p,account:a.id,found:Date.now()});added++;continue;}
      const next={...p};
      // A full Instagram set (post API) is never replaced by the partial set a profile grid or post page shows.
      if (existing.assetsVersion===4 && p.assetsVersion!==4) {delete next.assets;delete next.media;delete next.assetsCheckedAt;}
      Object.assign(existing,{...next,caption:p.caption||existing.caption,date:p.date||existing.date,
        assets:next.assets?.length?next.assets:existing.assets});
    }
    return added;
  }
  return {platforms,profile,uid,normalize,seed,accepts,merge};
})();
if (typeof module!=='undefined') module.exports=Monitor;
