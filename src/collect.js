'use strict';
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
function floorRange(from,to) {
  function parse(value,field) {
    const raw=String(value??'').trim().replace(/[０-９]/g,c=>String(c.charCodeAt(0)-0xff10));
    if (!raw) return null;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw) || +raw<1)
      throw Error(field+'请输入大于 0 的整数，或留空。');
    return +raw;
  }
  const first=parse(from,'起始楼层'),end=parse(to,'结束楼层');
  if (first===null && end===null) return null;
  const start=first??1;
  if (end!==null && end<start)throw Error('结束楼层不能小于起始楼层。');
  const label='第 '+start+' 楼'+(end===start?'':end===null?'至末楼':'至第 '+end+' 楼');
  return {start,end,label};
}
function selected(floor,range) {
  return !range || (floor>=range.start && (range.end===null || floor<=range.end));
}
// A pinned or popularity-sorted reply can precede lower floors. Only use an ordered
// page as a stopping point, unless all requested numbers have already been found.
function passedEnd(posts,range) {
  if(!range?.end)return false;
  const numbers=posts.map(p=>p.floor).filter(Boolean);
  return numbers.at(-1)>=range.end && numbers.every((n,i)=>!i || n>=numbers[i-1]);
}
function entries(data) {return data.posts.flatMap(p=>[p,...p.replies])}
function asText(data) {
  const out=[data.title,data.forum,data.url,'保存时间 '+data.savedAt,
    ...(data.range?['保存范围  '+data.range.label]:[]),
    '已读取 '+data.readPages.length+(data.range?'':' / '+data.pageCount)+' 页 · '+data.posts.length+' 个楼层 · '+data.replyCount+' 条楼中楼 · '+data.files+' 个媒体文件'];
  if (data.issues.length) out.push('','需要核对的内容',...data.issues.map(s=>'· '+s));
  function content(r) {
    return r.parts.map(p=>{
      if (p.type==='text')return p.text;
      if (p.type==='link')return p.text===p.url?p.url:p.text+' <'+p.url+'>';
      return '['+(p.alt||Tieba.mediaName[p.type])+' '+(p.file || p.urls[0] || '未提供链接')+']';
    }).join('').trim();
  }
  for(const p of data.posts) {
    out.push('','─'.repeat(42),(p.floor ?? '?')+' 楼   '+p.author+(p.isOP?'  [楼主]':'')+'   '+(p.time||'时间未显示'),content(p));
    p.replies.forEach((r,i)=>out.push('    ↳ '+(i+1)+'  '+r.author+'   '+(r.time||'时间未显示'),
      '      '+content(r).replace(/\n/g,'\n      ')));
  }
  return out.join('\n').replace(/\r?\n/g,'\r\n');
}
function gaps(posts,range,highest) {
  let prev=(range?.start??1)-1;const ranges=[];
  function missing(a,b) {
    if (b>=a) ranges.push(a===b?String(a):a+'–'+b);
  }
  for(const n of [...new Set(posts.map(p=>p.floor).filter(Boolean))].sort((a,b)=>a-b)) {
    missing(prev+1,n-1);
    prev=n;
  }
  if(range?.end && highest>=range.end)missing(prev+1,range.end);
  return ranges;
}

class Collector {
  constructor(io,update,delay=900) {
    this.io=io;this.update=update;this.delay=delay;this.stopped=false;
    this.banned=new Set();this.media=new Map();this.seen=new Map();this.last=0;
  }
  stop() {this.stopped=true;return this.io('stop')}
  guard() {if (this.stopped) throw Error('已停止')}
  async throttle() {
    this.guard();
    const wait=this.delay-(Date.now()-this.last);
    if (wait>0) await pause(wait);
    this.guard();this.last=Date.now();
  }
  report(label,detail='',ratio=0) {
    this.update({label,detail,ratio,page:this.n,pages:this.data.pageCount,
      floors:this.data.posts.length,replies:this.replyTotal,images:this.images,files:this.files});
  }
  async load(mode,page,allowAlternate=false) {
    const args={mode,page,size:this.size};
    await this.throttle();
    let raw=await this.io('page',args);
    this.guard();
    if (raw.blocked && allowAlternate) return {posts:[]};
    if (raw.blocked) {
      this.report('等待百度验证','请在贴吧窗口完成登录或验证');
      try { raw=await this.io('verify',args) }
      catch(e) {throw Error('验证已取消，未能继续读取帖子')}
      if (raw.blocked)throw Error('百度仍要求验证，请在右上角登录后重试');
    }
    if (raw.lost)throw Error(raw.title);
    return this.parse(raw,page);
  }
  parse(raw,page) {
    const parsed=Tieba.page(raw.html,typeof raw.meta==='string'?JSON.parse(raw.meta || '{}') || {} : raw.meta,raw.packet);
    if (parsed.tid && parsed.tid!==this.data.tid)throw Error('打开了其他帖子，为避免混入内容已停止');
    if (parsed.current && parsed.current!==page)throw Error('请求第 '+page+' 页时网页返回第 '+parsed.current+' 页');
    return parsed;
  }
  async subRequest(pid,page,parse) {
    const kind=pid?'single':'total';
    if (this.banned.has(kind))return null;
    await this.throttle();
    try {
      const raw=await this.io('comments',{fid:this.data.fid,pid,page});
      if (/百度安全验证<\/title>|访问过于频繁/.test(raw))throw Error('HTTP 403');
      return parse(raw);
    } catch(e) {
      this.guard();
      if (/403|429|验证|限流|Failed to fetch/.test(e.message)) {
        this.banned.add(kind);
        this.subReason='楼中楼请求未成功，请检查网络或登录状态';
      } else this.subReason=e.message;
      return null;
    }
  }
  async subReplies(posts) {
    const d=this.data;
    const need=p=>p.replies.length < p.expected || p.replies.some(r=>!r.time);
    let total;
    if (d.fid && (posts.some(need) || (!this.mobile && !this.modern))) {
      this.report('读取第 '+this.n+' 页的楼中楼',d.title);
      total=await this.subRequest('',this.n,Tieba.totalComments);
    }
    if (!total && !this.mobile && !posts.some(p=>p.expected) && this.subReason)
      d.issues.push('第 '+this.n+' 页未能核对楼中楼总数。'+this.subReason);
    for (const p of posts) {
      this.guard();
      const first=total?.get(p.id);
      if (first) {
        p.expected=Math.max(p.expected,first.count);
        Tieba.merge(p,first.replies);
      }
      if(need(p) && p.id && !this.banned.has('single')) {
        let last=Math.max(1,Math.ceil(p.expected/10));
        const fingerprints=new Set();
        for(let i=1;i<=last;i++) {
          this.report('读取 '+(p.floor || '?')+' 楼的回复','楼中楼第 '+i+' 页');
          const result=await this.subRequest(p.id,i,Tieba.parseComments);
          if (!result?.replies.length) break;
          const fp=result.replies.map(r=>r.id||r.text).join('|');
          if (fingerprints.has(fp))break;
          fingerprints.add(fp);
          p.expected=Math.max(p.expected,result.count);
          Tieba.merge(p,result.replies);
          last=Math.max(last,result.pages,Math.ceil(p.expected/10));
          if (!need(p) && i>=result.pages) break;
        }
      }
      this.replyTotal+=p.replies.length;
    }
  }
  async download(posts) {
    const parts=entries({posts}).flatMap(row=>row.parts).filter(p=>p.urls);
    const work=new Map();
    for(const m of parts) {
      const k=m.urls[0] || '';
      if (!k){m.error='未提供文件地址';continue}
      if (!work.has(k))work.set(k,[]);
      work.get(k).push(m);
    }
    const queue=[...work.entries()];
    let done=0;
    const worker=async()=>{
      while(queue.length && !this.stopped) {
        const [key,list]=queue.shift();
        const type=list[0].type;
        let rec=this.media.get(key);
        if(!rec) {
          rec={};
          for (const url of new Set(list.flatMap(p=>p.urls))) {
            if (this.stopped)break;
            try {
              rec.file=await this.io('media',{url,type});
              rec.source=url;delete rec.error;
              if (type==='image')this.images++;
              this.files++;
              break;
            } catch(e) {rec.error=e.message || '下载失败'}
          }
          this.media.set(key,rec);
        }
        list.forEach(p=>Object.assign(p,rec));done++;
        this.report('保存第 '+this.n+' 页的图片和附件',done+' / '+work.size+' 个资源',0.35+0.6*done/work.size);
      }
    };
    await Promise.all([worker(),worker(),worker()]);
    this.guard();
  }
  inspect() {
    const d=this.data;
    d.posts.sort((a,b)=>(a.floor||Number.MAX_SAFE_INTEGER)-(b.floor||Number.MAX_SAFE_INTEGER));
    d.gaps=gaps(d.posts,d.range,this.highest);
    if (d.gaps.length)d.issues.push('以下楼号在存档中有跳号，可能已删除、折叠或未加载。原楼号已保留。 '+d.gaps.join('、'));
    const all=entries(d);
    if(!d.range && d.declared && d.posts.length<d.declared)d.issues.push('电脑版列出 '+d.declared+' 个有效楼层，已保存 '+d.posts.length+' 个。');
    if(this.unnumbered)d.issues.push(this.unnumbered+' 条内容未显示楼号，无法判断是否在范围内，已跳过。');
    const anonymous=all.filter(p=>p.author==='未知用户').length;
    if(anonymous)d.issues.push(anonymous+' 条内容没有显示作者名。');
    for (const p of d.posts) {
      if(this.opId && p.authorId===this.opId)p.isOP=true;
      if(p.replies.length<p.expected)
        d.issues.push((p.floor||'?')+' 楼的楼中楼仅保存 '+p.replies.length+' / '+p.expected+' 条'+(this.subReason?'。'+this.subReason:''));
    }
    const undated=all.filter(p=>!p.time).length;
    const dateOnly=all.filter(p=>p.time && !p.time.includes(':')).length;
    if(undated || dateOnly)d.issues.push('时间按网页显示保存。'+(dateOnly?dateOnly+' 条未精确到分钟。':'')+(undated?undated+' 条未显示时间。':''));
    const unknown=all.filter(p=>p.text.includes('[网页附件 ')).length;
    if(unknown)d.issues.push(unknown+' 条内容包含无法识别的网页附件，已在正文中标出。');
    const noNum=d.posts.filter(p=>!p.floor).length;
    if (noNum)d.issues.push(noNum+' 条回复未显示楼层号。');
    const empty=all.filter(p=>!p.parts.length).length;
    if(empty)d.issues.push(empty+' 条内容为空或网页未提供可读取的正文。');
    const missing=all.flatMap(p=>p.parts).filter(m=>m.urls && !m.file);
    if(missing.length)d.issues.push(missing.length+' 处图片或音视频未下载，已尽量保留原链接。');
    d.failedMedia=missing.length;
    d.files=this.files;d.images=this.images;
    d.replyCount=all.length-d.posts.length;
    d.savedAt=new Date().toLocaleString('zh-CN',{hour12:false});
    d.issues=[...new Set(d.issues)];
  }
  async run(tid,mode,from,to) {
    const range=floorRange(from,to);
    const d=this.data={tid,url:'https://tieba.baidu.com/p/'+tid,title:'',forum:'',fid:'',range,pageCount:1,readPages:[],posts:[],issues:[]};
    this.n=1;this.size=30;this.files=this.images=this.replyTotal=0;
    this.highest=0;this.unnumbered=0;
    const checkpoints=[],scanned=new Set(),selectedNumbers=new Set();
    let source=mode==='mobile'?'mobile':'desktop';
    await this.io('begin',{tid,from:range?.start??'',to:range?.end??''});
    try {
      try {
        for(this.n=1;this.n<=d.pageCount;this.n++) {
          this.report('正在读取第 '+this.n+' 页',range?'保存范围为'+range.label:(d.title || '在内置浏览器中打开帖子'));
          let page=await this.load(source,this.n,mode==='auto' && this.n===1);
          if (this.n===1 && mode==='auto' && !passedEnd(page.posts,range) && (!page.posts.length || page.domOnly ||
              (page.guarded && (page.pages>1 || page.declared>page.posts.length)))) {
            this.report('正在读取手机网页版','桌面网页未显示全部楼层');
            const desktop=page;
            if (desktop.posts.length) {
              try {
                const alt=await this.load('mobile',1,true);
                if(alt.posts.length && (alt.posts.length>=page.posts.length || alt.pages>1)) {
                  page=alt;source='mobile';page.title ||= desktop.title;
                  page.declared=desktop.declared;
                  const byId=new Map(desktop.posts.map(p=>[p.id,p]));
                  const mobileIDs=new Set(page.posts.map(p=>p.id));
                  for(const p of page.posts){
                    const pc=byId.get(p.id);
                    if(!pc)continue;
                    if (pc.time)p.time=pc.time;
                    if (pc.parts.length && pc.parts.filter(t=>t.type==='image').length>=p.parts.filter(t=>t.type==='image').length) {
                      p.parts=pc.parts;p.text=pc.text;
                    }
                    p.expected=Math.max(p.expected,pc.expected);Tieba.merge(p,pc.replies);
                  }
                  page.primaryCount=page.posts.length;
                  page.posts.push(...desktop.posts.filter(p=>p.id && !mobileIDs.has(p.id)));
                  page.mixed=true;
                }
              } catch {page=desktop}
            } else {source='mobile';page=await this.load(source,1)}
          }
          if(!page.posts.length)throw Error('第 '+this.n+' 页没有可识别的楼层，请检查链接、登录状态或切换网页版本');
          this.mobile=page.mobile;
          this.modern=page.modern;
          d.source ||= page.mixed?'电脑与手机网页版':this.mobile?'手机网页版':'电脑网页版';
          d.declared ||= page.declared;
          this.size=page.pageSize;
          d.fid ||= page.fid;d.forum ||= page.forum;
          d.title ||= page.title || (selected(page.posts[0].floor,range) && page.posts[0].text.slice(0,50).trim().split('\n')[0]) || '贴吧帖子 '+tid;
          d.pageCount=Math.max(d.pageCount,page.pages);
          const fresh=[],before=scanned.size;
          for(const p of page.posts) {
            const k=p.id || (p.floor?'f'+p.floor:[p.author,p.time,p.text].join('|'));
            if(p.floor===1 && p.authorId)this.opId=p.authorId;
            if(range && !p.floor && !scanned.has(k))this.unnumbered++;
            scanned.add(k);
            this.highest=Math.max(this.highest,p.floor||0);
            if(!selected(p.floor,range))continue;
            if(range?.end)selectedNumbers.add(p.floor);
            if(this.seen.has(k)){Tieba.merge(this.seen.get(k),p.replies);continue}
            p.page=this.n;this.seen.set(k,p);fresh.push(p);d.posts.push(p);
          }
          if(scanned.size===before)throw Error('第 '+this.n+' 页重复返回已读取的楼层，已停止翻页');
          d.readPages.push(this.n);
          const complete=range?.end && selectedNumbers.size===range.end-range.start+1;
          const reached=complete || passedEnd(page.posts.slice(0,page.primaryCount),range);
          if(!complete) {
            if(page.guarded)d.issues.push('电脑网页提示登录后才能查看全部评论。已保留能读取的内容，登录贴吧后可重新保存。');
            if(page.domOnly)d.issues.push('仅保存了网页当前显示的楼层。');
            if(!range && page.folded)d.issues.push('网页提示有 '+page.folded+' 条折叠评论，可能未全部显示。');
            if(this.n===1 && !page.knownPageCount && !reached)d.issues.push('网页未提供明确页数，请对照原帖检查分页。');
          }
          if(!range && page.skipped)d.issues.push('第 '+this.n+' 页有 '+page.skipped+' 层未显示正文。');
          if(fresh.length) {
            await this.subReplies(fresh);
            this.report('正在保存第 '+this.n+' 页',d.title,0.35);
            await this.download(fresh);
            this.guard();
            await this.io('checkpoint',{page:this.n,data:JSON.stringify({tid,title:d.title,range,page:this.n,posts:fresh})});
            checkpoints.push(this.n);
          }
          this.guard();
          if(reached)break;
          if(page.guarded && this.n<d.pageCount) {d.interrupted=true;break}
        }
      } catch(e) {
        if (!d.posts.length)throw e;
        d.issues.push((this.stopped?'已手动停止':'读取中断。'+e.message)+'，保留已读取的内容。');
        d.interrupted=true;
      }
      if (!d.posts.length)throw Error((range?.label||'原帖')+'没有可保存的楼层。'+(d.issues[0] || '请检查楼号或确认原帖中有可见内容。'));
      this.report('正在生成离线文件',d.title,1);
      this.inspect();
      const path=await this.io('save',{data:JSON.stringify(d,null,2),text:asText(d),checkpoints:checkpoints.join(',')});
      return {data:d,path};
    } finally {await this.io('finish')}
  }
}
