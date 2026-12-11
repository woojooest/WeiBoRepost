'use strict';
const Media = (() => {
  function url(value) {
    try {
      const u = new URL(value);
      const h = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
      if (/\/t\d+\.\d+-19\//.test(u.pathname)) return '';
      return ['cdninstagram.com','fbcdn.net','twimg.com'].some(d=>h===d || h.endsWith('.'+d)) ? u.href : '';
    } catch { return ''; }
  }
  function normalize(items) {
    const seen = new Set();
    return (Array.isArray(items)?items:[]).flatMap(item=>{
      if (!item || !['image','video'].includes(item.type)) return [];
      const local=(v,ext)=>typeof v==='string'&&new RegExp('^/media/videos/[a-f0-9]{32}/'+ext+'$').test(v)?v:'';
      const src=url(item.url)||(item.type==='video'?local(item.url,'video\\.mp4'):''), poster=url(item.poster)||(item.type==='video'?local(item.poster,'poster\\.jpg'):'');
      if ((!src && !(item.type==='video' && poster)) || seen.has(src||poster)) return [];
      seen.add(src||poster);
      return [{type:item.type,url:src,poster,alt:String(item.alt||'').slice(0,600)}];
    }).slice(0,30);
  }
  const tiktok=v=>/https:\/\/(?:[\w-]+\.)?tiktok\.com\//i.test(String(v||''));
  // A TikTok link only stands for the post's video when the post carries no photos of its own.
  const isVideo=p=>p.media==='视频'||(p.assets||[]).some(a=>a.type==='video')||!!p.quotedVideo||(!['图片','轮播'].includes(p.media)&&[p.out,...(p.links||[]),p.caption].some(tiktok));
  function assetKey(value) {
    const u = new URL(value, 'http://localhost');
    // Instagram refreshes the signature and rotates CDN hosts for the same media path.
    return /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(u.hostname) ? u.pathname : u.href;
  }
  function archived(p) {
    return normalize(p.assets).map(a => {
      const local = a.url && p.archive?.files?.[assetKey(a.url)];
      const pattern = a.type === 'image' ? /^\/media\/archive\/[a-f0-9]{64}\.(jpg|png|gif|webp)$/ : /^\/media\/archive\/[a-f0-9]{64}\.mp4$/;
      return pattern.test(local) ? {...a,url:local} : a;
    });
  }
  function forPost(p) {
    const items = archived(p);
    if (p.video?.status !== 'ready') return items;
    const [local] = normalize([{type:'video',url:p.video.url,poster:p.video.poster,alt:'本地视频'}]);
    if (!local) return items;
    const videos = items.filter(a => a.type === 'video');
    if (videos.length === 1) return items.map(a => a.type === 'video' ? local : a);
    return videos.length ? items : [local, ...items];
  }
  return {url,normalize,isVideo,forPost,archived,assetKey};
})();
if(typeof module!=='undefined')module.exports=Media;
