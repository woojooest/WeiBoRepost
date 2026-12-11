'use strict';
// Tasks that run inside a dedicated Safari window, on the platform's own page.
// Each one is serialized with toString() and evaluated in the page, so it must be self-contained.

// Reads every item of an Instagram post (all carousel pages), in order.
async function instagramMedia(shortcode) {
  if (location.hostname !== 'www.instagram.com') throw Error('Instagram 页面不匹配');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let pk = 0n;
  for (const c of shortcode) {
    const n = chars.indexOf(c);
    if (n < 0) throw Error('无效帖子编号');
    pk = pk * 64n + BigInt(n);
  }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  try {
    const r = await fetch('/api/v1/media/' + pk + '/info/', {credentials:'include', headers:{'X-IG-App-ID':'936619743392459','X-Requested-With':'XMLHttpRequest'}, signal:controller.signal});
    if (!r.ok) throw Error('Instagram 帖子信息暂不可读（HTTP ' + r.status + '）');
    const item = (await r.json()).items?.[0];
    if (!item) throw Error('Instagram 未返回帖子信息，请确认已登录');
    const largest = list => [...(list || [])].filter(v => v.url).sort((a, b) => (b.width * b.height) - (a.width * a.height))[0]?.url || '';
    const assets = (item.carousel_media || [item]).map(entry => {
      const poster = largest(entry.image_versions2?.candidates);
      const video = largest(entry.video_versions);
      return video ? {type:'video', url:video, poster, alt:'视频'} : {type:'image', url:poster, alt:entry.accessibility_caption || ''};
    }).filter(v => v.url);
    return {assets, caption:item.caption?.text || '', date:item.taken_at ? new Date(item.taken_at * 1000).toISOString() : ''};
  } finally { clearTimeout(timer); }
}

// Reads the account's current stories from the stories page, which embeds them before anything is shown.
// It never presses "View story", so Instagram does not count the visit as a view.
async function instagramStories(handle) {
  if (location.hostname !== 'www.instagram.com') throw Error('Instagram 页面不匹配');
  const find = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 60) return null;
    if (o.xdt_api__v1__feed__reels_media) return o.xdt_api__v1__feed__reels_media;
    for (const v of Object.values(o)) { const f = find(v, depth + 1); if (f) return f; }
    return null;
  };
  let data = null;
  for (let i = 0; i < 30 && !data; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 500));
    // Without active stories Instagram leaves the stories page.
    if (!location.pathname.toLowerCase().startsWith('/stories/' + handle.toLowerCase())) return [];
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (!s.textContent.includes('xdt_api__v1__feed__reels_media')) continue;
      try { data = find(JSON.parse(s.textContent)); } catch {}
      if (data) break;
    }
    if (!data && i >= 16 && document.readyState === 'complete') return [];
  }
  if (!data) return [];
  const reel = (data.reels_media || []).find(r => !r.user?.username || r.user.username.toLowerCase() === handle.toLowerCase());
  const largest = list => [...(list || [])].filter(v => v.url).sort((a, b) => (b.width * b.height) - (a.width * a.height))[0]?.url || '';
  return (reel?.items || []).map(item => {
    const poster = largest(item.image_versions2?.candidates), video = largest(item.video_versions);
    const links = [...(item.story_feed_media || []).map(m => m.media_code && 'https://www.instagram.com/p/' + m.media_code + '/'),
      ...(item.story_link_stickers || []).map(l => l.story_link?.url)].filter(Boolean);
    return {pk:String(item.pk || String(item.id).split('_')[0]), date:item.taken_at ? new Date(item.taken_at * 1000).toISOString() : '',
      endsAt:item.expiring_at ? item.expiring_at * 1000 : 0, links,
      assets:video ? [{type:'video', url:video, poster, alt:'快拍视频'}] : poster ? [{type:'image', url:poster, alt:item.accessibility_caption || ''}] : []};
  }).filter(v => /^\d+$/.test(v.pk) && v.assets.length);
}

// Which Instagram account this Safari is signed in to.
async function instagramViewer() {
  if (location.hostname !== 'www.instagram.com') throw Error('Instagram 页面不匹配');
  const id = document.cookie.match(/(?:^|;\s*)ds_user_id=(\d+)/)?.[1];
  if (!id) return {loggedIn:false, message:'Instagram 未登录，请在 Safari 打开 instagram.com 登录'};
  // The page embeds the signed-in viewer; the users API is rate limited (429) and not needed.
  const text = [...document.scripts].map(s => s.textContent).join(' ');
  const name = text.match(/"xdt_viewer":\{"user":\{"username":"([\w.]+)"/)?.[1] || '';
  return {loggedIn:true, name};
}

// Which X account this Safari is signed in to. X renders its navigation a moment after load.
async function xViewer() {
  if (location.hostname !== 'x.com') throw Error('X 页面不匹配');
  for (let i = 0; i < 40; i++) {
    const profile = document.querySelector('nav a[aria-label="Profile"][href]');
    if (profile) return {loggedIn:true, name:profile.getAttribute('href').replace(/^\//, '')};
    if (/^\/(i\/flow\/login|login)/.test(location.pathname) || document.querySelector('a[href="/login"],a[href^="/i/flow/login"]')) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return {loggedIn:false, message:'X 未登录，请在 Safari 打开 x.com 登录'};
}

module.exports = {instagramMedia, instagramStories, instagramViewer, xViewer};
