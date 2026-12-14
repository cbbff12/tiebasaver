(async()=>{
const log=line=>rpc('testLog',{line});
function check(val,msg){if(!val)throw Error(msg)}
const seed='1234567890';
function post(i,body,count=0) {
  const f={content:{post_id:100+i,post_no:i,comment_num:count},author:{user_id:i===4?1:i,user_name:'访客 '+i}};
  return '<div class="l_post j_l_post" data-field=\''+JSON.stringify(f)+'\'><div class="d_post_content">'+body+'</div><span class="tail-info">'+i+'楼</span><span class="tail-info">2026-06-02 13:25</span></div>';
}
function reply(i) {return '<li class="lzl_single_post" data-field=\'{"spid":'+(700+i)+',"showname":"读者 '+i+'"}\'><div class="lzl_cnt"><span class="lzl_content_main">回复 '+i+'</span><span class="lzl_time">2026-06-02 14:02</span></div></li>'}
const pc1='<h1 class="core_title_txt">周末去海边，分享一路风景</h1><div class="l_reply_num">共<span>2</span>页</div>'+
 post(1,'今天的日落<br>海边散步。<img data-original="https://tiebapic.baidu.com/forum/pic/item/a.jpg"><a href="javascript:void(0)"> 链接</a>',11)+
 post(2,'needle &lt;/script&gt;&lt;script&gt;window.pwned=true&lt;/script&gt;');
const pc2=post(2,'needle')+post(4,'再放一张图。<img src="//tiebapic.baidu.com/forum/pic/item/a.jpg">');
let media=0;
async function fake(op,a) {
  if(op==='page') return {html:a.page===1?pc1:pc2,meta:{tid:seed,fid:'123',current:a.page}};
  if(op==='comments'){
    if(!a.pid)return '{"errno":0,"data":{"comment_list":{}}}';
    return (a.page===1?Array.from({length:10},(_,i)=>reply(i)).join(''):reply(9)+reply(10))+
      '<li class="lzl_li_pager" data-field=\'{"total_num":11,"total_page":2}\'></li>';
  }
  if(op==='media'){media++;return rpc('testImage')}
  return rpc(op,a);
}
try {
  const {samples,live,full,multi}=await rpc('testInit');
  check(Tieba.threadId('分享链接 https://tieba.baidu.com/p/1234567890?pn=4&see_lz=1')===seed && Tieba.threadId(seed)===seed,'ID');
  check(Tieba.threadId('https://tieba.baidu.com/mo/q/m?kz='+seed)===seed && !Tieba.threadId('https://other.com/p/9999'),'mobile ID');
  check(Tieba.page('<title>百度安全验证</title>').posts.length===0,'block page');
  if(samples) {
    const sample=file=>rpc('testSample',{file});
    const small=Tieba.page(await sample('wap-small.html'));
    const p1=Tieba.page(await sample('wap-page1.html')),p2=Tieba.page(await sample('wap-page2.html'));
    const tc=Tieba.totalComments(await sample('total-comment.json')),sub=Tieba.parseComments(await sample('comment-page1.html'));
    await log(JSON.stringify({counts:[small.posts.length,p1.posts.length,p2.posts.length],pn:[p1.current,p2.current,p1.pages],pid:p1.tid,images:p1.posts[0]?.parts.filter(p=>p.type==='image').length,sub:sub.replies.length,tc:tc.size}));
    check(p1.posts.length===29&&p2.posts.length===30&&p1.pages===8&&p2.current===2,'wap pagination');
    check(p1.fid==='24342155'&&p1.tid==='6826726803'&&p1.posts[0].parts.filter(p=>p.type==='image').length===2,'wap metadata');
    check(p1.posts[3].expected===9 && p1.posts[3].replies.length===2,'inline');
    check(small.posts.length===9&&sub.replies.length===10&&sub.replies.every(r=>r.time && r.author && r.id),'lzl');
    for(const p of small.posts)Tieba.merge(p,tc.get(p.id)?.replies||[]);
    const rr=small.posts.flatMap(p=>p.replies);
    check(rr.length===15&&rr.every(r=>r.time && r.text),'merge timestamps '+rr.length);
    await log('Web page fixtures passed');
  }
  const archive=await new Collector(fake,update,0).run(seed,'auto');
  const d=archive.data;
  await log(JSON.stringify({total:d.posts.length,sub:d.replyCount,files:d.files,issues:d.issues}));
  check(d.posts.length===3&&d.replyCount===11&&d.gaps.join()==='3'&&d.posts[2].isOP,'desktop merge');
  check(d.posts[0].text.includes('\n')&&media===1&&d.files===1&&d.posts[0].time.includes('13:25'),'content');
  status('warning','已保存，有 1 项需核对','《'+d.title+'》 • 打开离线阅读页可查看缺失说明。');
  counts(2,2,3,11,1,100);$('reader').hidden=false;
  await rpc('testUI');
  const r=JSON.parse(await rpc('testRead'));
  await log('Offline reader '+JSON.stringify(r));
  check(r.count===3&&r.filtered===1&&r.jumped&&r.images===52&&!r.bad,'offline reader');
  let written=false;
  const c=new Collector(async(op,a)=>{
    if(op==='page')return {html:pc1};
    if(op==='comments')throw Error('HTTP 403');
    if(op==='media')throw Error('HTTP 404');
    if(op==='checkpoint')c.stopped=true;
    if(op==='save')written=true;
  },()=>{},0);
  const part=(await c.run(seed,'auto')).data;
  check(part.interrupted && written && part.failedMedia===1 && part.issues.some(x=>x.includes('0 / 11')),'partial');
  const modern=(await new Collector(rpc,update,30).run(seed,'desktop')).data;
  await log('Virtual list '+JSON.stringify({pages:modern.readPages,floors:modern.posts.map(p=>p.floor),issues:modern.issues}));
  check(modern.posts.length===3 && modern.readPages.length===2 && modern.posts[0].time==='2021-01-01 08:00:00'
    && modern.posts[2].text==='回复2' && modern.posts[2].author==='其他用户','modern pagination');
  if(full||multi) {
    try {
      const fullTest=new Collector(async(op,a)=>{
        if(op==='verify')throw Error('Requires interactive login');
        if(op==='page')await log('Page '+a.page+' '+a.mode);
        return rpc(op,a);
      },update,1600);
      const {data}=await fullTest.run(multi?'6826726803':'8752343543','auto');
      await log(JSON.stringify({pages:data.pageCount,floors:data.posts.length,read:data.readPages.length,sub:data.replyCount,images:data.images,issues:data.issues}));
    } catch(e) {await log('Public test incomplete '+e.message)}
  }
  if(live) {
    await rpc('begin',{tid:'6826726803'});
    try {
      for(const mode of ['desktop']) {
        const raw=await rpc('page',{page:1,size:30,mode});
        await log(JSON.stringify({mode,blocked:raw.blocked}));
        if(raw.blocked)break;
        const pg=Tieba.page(raw.html,JSON.parse(raw.meta||'{}'),raw.packet);
        await log(JSON.stringify({mode,blocked:raw.blocked,guarded:pg.guarded,pages:pg.pages,count:pg.posts.length,sourceLength:raw.html.length,parts:pg.posts[0]?.parts.map(p=>p.type)}));
        if(pg.posts.length){
          const part=pg.posts[0].parts.find(p=>p.type==='image');
          if(part){
            for (const url of part.urls) {
              try {await rpc('media',{url,type:'image'});await log('Live image OK');break}
              catch(e){await log('Live image result '+e.message)}
            }
          }
          if(pg.fid)try {
            const t=await rpc('comments',{fid:pg.fid,page:1,pid:''});
            await log('Live comment batches '+Tieba.totalComments(t).size);
          }catch(e){await log('Live comments '+e.message)}
          const parent=pg.posts.find(p=>p.expected>2);
          if(parent)try {
            const rows=await rpc('comments',{fid:pg.fid,page:1,pid:parent.id});
            await log('Single floor rows '+Tieba.parseComments(rows).replies.length);
          }catch(e){await log('Live sub '+e.message)}
          if(pg.pages>1 && !pg.guarded) {
            await pause(1300);
            const second=await rpc('page',{page:2,size:pg.pageSize,mode});
            const other=Tieba.page(second.html,JSON.parse(second.meta||'{}'),second.packet);
            await log(JSON.stringify({current:other.current,size:other.posts.length,blocked:second.blocked}));
          }
          break;
        }
      }
    } catch(e){await log('Live request '+e.message)}
    finally{await rpc('finish')}
  }
  await rpc('testDone',{line:'PASS'});
} catch(e) {await rpc('testDone',{line:'FAIL '+e.message+'\n'+e.stack})}
})();
