(() => {
  // This script reads the rendered page. It never reads session cookies or calls private endpoints.
  const text = el => el?.innerText?.trim() || '';
  const mediaURL = value => {
    try {
      const u=new URL(value);
      if(/\/t\d+\.\d+-19\//.test(u.pathname))return '';
      return u.protocol==='https:' && ['cdninstagram.com','fbcdn.net','twimg.com'].some(h=>u.hostname===h||u.hostname.endsWith('.'+h)) ? u.href : '';
    } catch {return '';}
  };
  const image = img => ({type:'image',url:mediaURL(img?.currentSrc||img?.src),alt:img?.alt||''});
  // Instagram post media; videos first, then photos that belong to this post.
  const assets = container => {
    const result=[],seen=new Set();
    const add = item => {const key=item.url||item.poster;if(key&&!seen.has(key)){seen.add(key);result.push(item);}};
    for(const video of container.querySelectorAll('video')) {
      add({type:'video',url:mediaURL(video.currentSrc||video.src||video.querySelector('source')?.src),poster:mediaURL(video.poster),alt:'视频'});
    }
    for(const img of container.querySelectorAll('img')) {
      const src=mediaURL(img.currentSrc||img.src);
      if(!src || /profile_pic|s150x150|s44x44/i.test(src))continue;
      if(/profile picture|头像|頭像|大頭貼|プロフィール写真/i.test(img.alt||''))continue;
      // New Instagram layouts omit <article>; main also contains recommended post grids.
      // Grid thumbnails are links to other posts, never media belonging to this detail page.
      const link=img.closest('a[href]');
      if(link && /\/(p|reel)\/[\w-]+\/?$/.test(link.pathname) && link.pathname.replace(/\/$/,'')!==location.pathname.replace(/\/$/,''))continue;
      if(link && !/\/(p|reel)\/[\w-]+\/?$/.test(link.pathname))continue;
      if(Math.max(img.naturalWidth||0,img.width||0)<200)continue;
      if(result.some(v=>v.type==='video'&&v.poster===src))continue;
      add(image(img));
    }
    return result.slice(0,30);
  };
  const path = location.pathname;
  const main = document.querySelector('main,[role="main"]');
  const visibleText = text(main || document.body);
  const response = {path, items: [], ready: false, bottom: false};
  const end = () => JSON.stringify(response);
  const fail = message => { response.error = message; return end(); };
  if (/^\/(accounts\/login|challenge|accounts\/suspended|i\/flow\/login|login)(\/|$)/i.test(path)) return fail('需要在 Safari 中登录或完成账号验证。');
  if (!main) return end();
  if (location.hostname === 'x.com') {
    const profile = path.split('/')[1]?.toLowerCase();
    // Parts of a post that are its own, not those of a post it quotes (quotes are nested <article>s).
    const own = (a, selector) => [...a.querySelectorAll(selector)].filter(e => e.closest('article') === a);
    const spell = n => n.nodeType === 3 ? n.textContent : n.nodeName === 'IMG' ? n.alt || '' : [...n.childNodes].map(spell).join('');
    const isVideo = box => !!box.querySelector('video,[aria-label="Video"]');
    for (const a of [...main.querySelectorAll('article')].filter(a => !a.parentElement?.closest('article'))) {
      const href = own(a, 'a[id$="-time"][href*="/status/"]')[0]?.getAttribute('href') || '';
      const match = href.match(/^\/(\w+)\/status\/(\d+)\/?$/);
      // Reposts link to the original author's post and are skipped, as before.
      if (!match || match[1].toLowerCase() !== profile) continue;
      // X translates posts automatically; the repost needs the author's own words.
      const original = own(a, 'button').find(b => /^(show original|显示原文|顯示原文|原文を表示|원문 보기)$/i.test(text(b)));
      if (original) { original.click(); response.loading = (response.loading || 0) + 1; }
      // The display name, emoji included, lets a notification that shows only the name find this account.
      const name = own(a, '[id$="-author"] a[href] [dir="auto"]')[0];
      if (name && !response.name) response.name = spell(name).trim();
      const body = own(a, '[id$="-text"]')[0];
      const attachments = own(a, '[id$="-attachments"]')[0];
      const quoted = attachments?.querySelector('article');
      const tags = own(a, '[id$="-text"] a').map(text).filter(s => /^#[\p{L}\p{N}_]+$/u.test(s));
      // Short links keep only their visible text; the service expands the ones that name TikTok or a post.
      const links = [...new Set(own(a, 'a[href]').flatMap(link => {
        const url = link.href, shown = text(link);
        if (/^https:\/\/t\.co\/\w+$/.test(url)) return /tiktok\.com\/|\/status\/\d+/i.test(shown) ? [url] : [];
        const status = url.match(/^https:\/\/x\.com\/\w+\/status\/\d+/);
        return status ? [status[0]] : [];
      }).concat([...(quoted?.querySelectorAll('a[href*="/status/"]') || [])].map(l => l.href.match(/^https:\/\/x\.com\/\w+\/status\/\d+/)?.[0]).filter(Boolean).slice(0, 1)))];
      const photos = attachments ? own(a, '[id$="-attachments"] a[href*="/photo/"] img') : [];
      const videos = attachments ? [...attachments.querySelectorAll('[aria-label="Video"]')].filter(v => v.closest('article') === a) : [];
      const cards = attachments ? own(a, '[id$="-attachments"] img[alt="Card image"]') : [];
      // X draws the media box first and fills in the photo a moment later.
      if (photos.some(img => !mediaURL(img.currentSrc || img.src || ''))) response.loading = (response.loading || 0) + 1;
      const assets = [
        ...videos.map(box => {
          const video = box.querySelector('video');
          return {type:'video', url:mediaURL(video?.currentSrc || video?.src || ''), alt:'视频',
            poster:mediaURL(video?.poster || '') || mediaURL(box.querySelector('img')?.currentSrc || box.querySelector('img')?.src || '')};
        }),
        ...photos.map(image), ...cards.map(image)
      ].filter(item => item.url || item.poster).slice(0, 30);
      const media = videos.length ? '视频' : photos.length ? '图片' : cards.length || body?.querySelector('a[href^="https://t.co/"]') ? '外链' : '文字';
      // Post ids carry their creation time (milliseconds since 2010-11-04 01:42:54.657 UTC, shifted 22 bits).
      const date = new Date(Number(BigInt(match[2]) >> 22n) + 1288834974657).toISOString();
      response.items.push({id:match[2], url:'https://x.com' + href, caption:text(body), tags, media, links,
        quotedVideo:!!quoted && isVideo(quoted), assets, assetsCheckedAt:Date.now(), date,
        pinned:own(a, '[data-icon="icon-pin-fill"]').length > 0, author:match[1]});
    }
  } else {
    const detail = path.match(/\/(p|reel)\/([\w-]+)\/?$/);
    if (detail) {
      const post = document.querySelector('[role="dialog"] article,main article,article') || main;
      const time = post.querySelector('time[datetime]');
      if (time) {
        const og = document.querySelector('meta[property="og:description"]')?.content || '';
        const match = og.match(/:\s*["“]([\s\S]*)["”]\.?\s*$/);
        const caption = text(post.querySelector('h1')) || match?.[1] || '';
        response.detail = {caption, date:time.dateTime, assets:assets(post), assetsCheckedAt:Date.now()};
        response.ready = true;
      }
      return end();
    }
    const owner = path.split('/')[1].toLowerCase();
    const found = new Set();
    for (const a of main.querySelectorAll('a[href]')) {
      const p = a.pathname.match(/^\/(?:(\w[\w.]*)\/)?(p|reel)\/([\w-]+)\/?$/);
      if (!p || (p[1] && p[1].toLowerCase() !== owner) || found.has(p[3])) continue;
      if (!a.querySelector('img,video')) continue;
      found.add(p[3]);
      const labels = [...a.querySelectorAll('[aria-label],title')].map(n=>n.getAttribute('aria-label') || n.textContent).join(' ');
      response.items.push({id:p[3], url:'https://www.instagram.com' + a.pathname,
        caption:'', alt:a.querySelector('img')?.alt || '', tags:[], date:'',
        assets:[image(a.querySelector('img'))].filter(v=>v.url),
        pinned:/pinned|置顶|置頂|固定/i.test(labels), author:owner,
        media:/carousel|轮播|輪播|複数/i.test(labels) ? '轮播' : p[2] === 'reel' || /reel|video|视频/i.test(labels) ? '视频' : '图片'});
    }
  }
  response.ready = response.items.length > 0;
  if (!response.ready) {
    const loggedOut = location.hostname === 'x.com'
      ? !!document.querySelector('a[href="/login"],a[href^="/i/flow/login"]') && !document.querySelector('nav a[aria-label="Profile"]')
      : !!document.querySelector('input[name="username"],a[href^="/accounts/login"]');
    if (loggedOut) return fail((location.hostname === 'x.com' ? 'X' : 'Instagram') + ' 未登录：请在 Safari 打开 ' + location.hostname.replace('www.','') + ' 登录后重试。');
    if (/account doesn.t exist|page isn.t available|this account is private|this account is protected|帖子已受保护|私密帐户|账号不存在|something went wrong|try again later|couldn.t load/i.test(visibleText)) return fail('页面不可读取，可能为私密账号、页面异常或访问受限。');
    if (/no posts yet|hasn.t posted|还没有帖子|尚無貼文|暂无帖子/i.test(visibleText)) {
      response.ready = true; response.empty = true;
    }
  }
  response.bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 12;
  return end();
})()
