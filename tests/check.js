'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const M=require('../web/model.js');
const Media=require('../web/media.js');
assert.equal(Media.url('javascript:alert(1)'), '');
assert.equal(Media.url('https://cdninstagram.com.attacker.test/a.jpg'), '');
assert.equal(Media.url('https://user:pass@pbs.twimg.com/a.jpg'), '');
assert.equal(Media.url('https://127.0.0.1/a.jpg'), '');
assert.equal(Media.url('https://scontent.cdninstagram.com/v/t51.89012-19/avatar.png'), '');
assert.equal(Media.normalize([{type:'video',url:'blob:temporary',poster:'https://pbs.twimg.com/cover.jpg'}])[0].url,'');
assert.equal(Media.normalize([{type:'image',url:'https://pbs.twimg.com/photo.jpg'},{type:'image',url:'https://pbs.twimg.com/photo.jpg'}]).length,1);
assert.equal(Media.forPost({video:{status:'ready',url:'/media/videos/'+'a'.repeat(32)+'/video.mp4',poster:'/media/videos/'+'a'.repeat(32)+'/poster.jpg'}})[0].type,'video');
assert.equal(Media.normalize([{type:'video',url:'/media/videos/../../etc/passwd'}]).length,0);
const seed=M.seed();
assert.deepEqual([seed.accounts,seed.posts],[[],[]]);
const x=M.normalize('x','example_creator','NEWS'), ig=M.normalize('ig','example_gallery');
seed.accounts.push(x,ig);
seed.posts.push({account:x.id,id:'2130218618025914511',author:x.handle,date:'2026-12-08T16:31:00+08:00',caption:'Weekly update #NEWS',url:'https://x.com/example_creator/status/2130218618025914511',media:'外链',tags:['#NEWS']});
assert.equal(M.normalize('x','https://x.com/example_creator/','#NEWS').id,x.id);
assert.equal(M.normalize('ig','@example_gallery').id,ig.id);
assert.throws(()=>M.normalize('x','https://instagram.com/user'));
assert.throws(()=>M.normalize('ig','https://www.instagram.com/p/sample/'));
assert.equal(M.accepts(x,{author:x.handle,caption:'#NEWSfans',tags:[]}),false);
assert.equal(M.accepts(x,{author:x.handle,caption:'#news!',tags:[]}),true);
assert.equal(M.accepts(x,{author:'elsewhere',caption:'#NEWS',tags:[]}),false);
assert.equal(M.merge(seed,x,[{...seed.posts[0]}]),0);
assert.equal(seed.posts.length,1);
const ctx=vm.createContext({Monitor:M,URL,setTimeout:f=>f()});
vm.runInContext(fs.readFileSync(require.resolve('../web/poller.js'),'utf8'),ctx);
function gateway(pages){
  let step=0,closed=false;
  return {get closed(){return closed;},async invoke(op){
    if(op==='open')return 45;
    if(op==='read')return JSON.stringify(pages[step]);
    if(op==='scroll')step++;
    if(op==='close')closed=true;
  }};
}
(async()=>{
  const a={...x,frontier:['old']}, post=id=>({id,author:x.handle,tags:['#NEWS'],caption:'Test',pinned:false});
  const pg=(...items)=>({path:'/example_creator',ready:true,items});
  let g=gateway([pg({...post('old'),pinned:true},post('new1')),pg(post('new2'),post('old'))]);
  const r=await ctx.scanAccount(a,seed,g.invoke);
  assert.equal(r.warning,'');assert(g.closed);assert.equal(r.items.length,3);
  assert.deepEqual(Array.from(r.front),['new1','new2','old']);
  g=gateway([{error:'需要登录'}]);
  await assert.rejects(ctx.scanAccount(a,seed,g.invoke),/需要登录/);assert(g.closed);
  g=gateway([{path:'/example_creator',ready:true,empty:true,items:[]}]);
  assert.equal((await ctx.scanAccount(a,seed,g.invoke)).items.length,0);
  // Pinned Instagram posts need the same detail/date/media enrichment as ordinary posts.
  const pinned={id:'pinned',author:ig.handle,url:'https://www.instagram.com/p/pinned/',pinned:true,caption:'',tags:[],date:'',assets:[]};
  let detail=false,closed=false,detailReads=0;
  const collected=await ctx.scanAccount({...ig,frontier:[]},seed,async(op,args)=>{
    if(op==='open')return 46;
    if(op==='navigate'&&args.url.includes('/stories/'))return;
    if(op==='igstories')return [];
    if(op==='navigate'){detail=true;return;}
    if(op==='close'){closed=true;return;}
    if(op==='read')return JSON.stringify(detail?{path:'/p/pinned/',ready:true,detail:{date:'2026-06-15T12:00:00Z',caption:'Pinned',assets:++detailReads===1?[]:[{type:'image',url:'https://scontent.cdninstagram.com/photo.jpg'}],assetsCheckedAt:1}}:{path:'/example_gallery/',ready:true,items:[pinned]});
  });
  assert(closed);assert(detail);assert.equal(detailReads,2);assert.equal(collected.items[0].date,'2026-06-15T12:00:00Z');assert.equal(collected.items[0].assets.length,1);
  // Instagram carousels: the post API supplies every page, replacing the 1–2 the page had rendered.
  const carousel={id:'car',author:ig.handle,url:'https://www.instagram.com/p/car/',pinned:false,caption:'',tags:[],date:'',assets:[]};
  const nine=Array.from({length:9},(_,i)=>({type:'image',url:'https://scontent.cdninstagram.com/'+i+'.jpg'}));
  let onDetail=false;
  const full=await ctx.scanAccount({...ig,frontier:[]},seed,async(op,args)=>{
    if(op==='open')return 47;
    if(op==='navigate'&&args.url.includes('/stories/'))return;
    if(op==='igstories')return [];
    if(op==='navigate'){onDetail=true;return;}
    if(op==='igmedia')return {assets:nine,caption:'Full',date:'2026-12-01T00:00:00Z'};
    if(op==='read')return JSON.stringify(onDetail?{path:'/p/car/',ready:true,detail:{date:'2026-12-01T00:00:00Z',caption:'Car',assets:nine.slice(0,2),assetsCheckedAt:1}}:{path:'/example_gallery/',ready:true,items:[carousel]});
  });
  assert(!onDetail,'the post API is used without opening the post page');assert.equal(full.items[0].assets.length,9);assert.equal(full.items[0].assetsVersion,4);assert.equal(full.items[0].caption,'Full');assert.equal(full.items[0].media,'轮播');
  // A post already read in full is not fetched again until its signed image addresses are about to expire.
  const signed=days=>({type:'image',url:'https://scontent.cdninstagram.com/a.jpg?oe='+Math.floor(Date.now()/1000+days*86400).toString(16)});
  const known=(id,days)=>({account:ig.id,id,author:ig.handle,caption:'Known',date:'2026-06-01T00:00:00Z',media:'轮播',assetsVersion:4,assets:[signed(days),signed(days)]});
  const igState={posts:[known('fresh',4),known('soon',0.5)]};
  const asked=[];let storyPage='';
  const cached=await ctx.scanAccount({...ig,frontier:['fresh']},igState,async(op,args)=>{
    if(op==='open')return 50;
    if(op==='igmedia'){asked.push(args.shortcode);return {assets:nine};}
    if(op==='navigate'){storyPage=args.url;return;}
    if(op==='igstories')return [{pk:'4047',date:'2026-12-09T00:00:00Z',endsAt:Date.now()+3600000,links:['https://www.instagram.com/p/Reel1/'],assets:[{type:'video',url:'https://scontent.cdninstagram.com/s.mp4',poster:'https://scontent.cdninstagram.com/s.jpg'}]}];
    if(op==='read')return JSON.stringify({path:'/example_gallery/',ready:true,items:['fresh','soon'].map(id=>({...carousel,id,pinned:id==='fresh',media:'图片',assets:[]}))});
  });
  assert.deepEqual(asked,['soon'],'only the post whose images are about to expire is fetched again');
  // Stories are read from the stories page each run and kept as their own items, outside the bookmark.
  assert.equal(storyPage,'https://www.instagram.com/stories/example_gallery/');assert.equal(cached.stories,1);assert.doesNotMatch(cached.warning,/快拍/);
  const story=cached.items.find(p=>p.id==='story-4047');
  assert.equal(story.url,'https://www.instagram.com/stories/example_gallery/4047/');assert.equal(story.media,'快拍');assert(story.story);assert.equal(story.assets[0].type,'video');assert(!cached.front.includes('story-4047'));
  assert.equal(M.merge(igState,ig,cached.items),1);assert(igState.posts.some(p=>p.id==='story-4047'));
  const brokenStories=await ctx.scanAccount({...ig,frontier:['fresh']},igState,async(op)=>{
    if(op==='open')return 51;
    if(op==='igstories')throw Error('timeout');
    if(op==='read')return JSON.stringify({path:'/example_gallery/',ready:true,items:[]});
  });
  assert.match(brokenStories.warning,/快拍未能读取/);
  // Every action that reaches the site is followed by a random 1–2 s pause.
  const delays=[],ops=[];
  const pacedCtx=vm.createContext({Monitor:M,URL,setTimeout:(f,ms)=>{delays.push(ms);f();}});
  vm.runInContext(fs.readFileSync(require.resolve('../web/poller.js'),'utf8'),pacedCtx);
  await pacedCtx.scanAccount({...ig,frontier:['fresh']},igState,async(op)=>{ops.push(op);
    if(op==='open')return 52;
    if(op==='igstories')return [];
    if(op==='igmedia')return {assets:nine};
    if(op==='read')return JSON.stringify({path:'/example_gallery/',ready:true,items:[{...carousel,id:'new1'},{...carousel,id:'new2'}]});
  });
  const siteActions=ops.filter(o=>['open','navigate','scroll','igmedia','igstories'].includes(o)).length;
  assert(siteActions>=5);assert.equal(delays.filter(ms=>ms>=1000&&ms<2000&&!Number.isInteger(ms)).length,siteActions,'one random 1–2 s pause per site action (fixed load waits are whole numbers)');
  const fresh=cached.items.find(p=>p.id==='fresh');assert.equal(fresh.assets.length,2);assert.equal(fresh.media,'轮播');
  // A video whose player has not loaded yet is read again instead of being saved as an empty photo post.
  let loadingReads=0;
  const settled=await ctx.scanAccount({...x,frontier:[]},seed,async(op)=>{
    if(op==='open')return 53;
    if(op==='read'){const page=pg(post('vid'));if(++loadingReads<3){page.loading=1;page.items[0].media='图片';}else{page.items[0].media='视频';page.items[0].assets=[{type:'video',url:'',poster:'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg'}];}return JSON.stringify(page);}
  });
  assert.equal(loadingReads,3);assert.equal(settled.items[0].media,'视频');
  let stuck=0;
  const gaveUp=await ctx.scanAccount({...x,frontier:[]},seed,async(op)=>{
    if(op==='open')return 54;
    if(op==='read'){stuck++;return JSON.stringify({...pg(post('slow')),loading:1});}
  });
  assert.equal(gaveUp.items[0].id,'slow');assert(stuck<=10,'media that never loads does not hold up the poll');
  // A profile that never renders is reloaded once before giving up.
  let reloaded=false;
  const slow=await ctx.scanAccount({...x,frontier:[]},seed,async(op)=>{
    if(op==='open')return 48;
    if(op==='navigate'){reloaded=true;return;}
    if(op==='read')return JSON.stringify(reloaded?pg(post('fresh')):{path:'/example_creator',ready:false,items:[]});
  });
  assert(reloaded);assert.equal(slow.items[0].id,'fresh');
  const withMedia={...seed.posts[0],assets:[{type:'image',url:'https://pbs.twimg.com/photo.jpg'}]};
  M.merge(seed,x,[withMedia]);M.merge(seed,x,[{...withMedia,assets:[]}]);
  assert.equal(seed.posts[0].assets.length,1);
  // A failed refresh (profile grid only) must not shrink a full carousel that is already saved.
  const igSeed={posts:[{account:ig.id,id:'car',author:ig.handle,caption:'Car',tags:[],media:'轮播',assets:nine,assetsVersion:4}]};
  M.merge(igSeed,ig,[{...carousel,media:'图片',assets:nine.slice(0,1)}]);
  assert.equal(igSeed.posts[0].assets.length,9);assert.equal(igSeed.posts[0].media,'轮播');
  // Scrolling waits for new posts, and a scan that never reaches the bookmark says so.
  const lost=await ctx.scanAccount({...x,frontier:['gone']},seed,async(op)=>{
    if(op==='open')return 49;
    if(op==='read')return JSON.stringify(pg(post('top')));
  });
  assert.equal(lost.covered,false);assert.match(lost.warning,/未追溯/);
  console.log('账号校验、标签、去重、增量翻页、错误清理、媒体地址过滤与去重、置顶帖时间和媒体补齐、轮播整组图片、主页加载慢自动刷新、翻页等待新帖、未追溯到上次记录时保留书签、既有预览和整组图片不被覆盖、已读帖子到图片快过期才重取、Instagram 快拍收集、每次网页操作后随机停 1–2 秒、X 视频等加载完再读：通过');
})().catch(e=>{console.error(e);process.exitCode=1;});
