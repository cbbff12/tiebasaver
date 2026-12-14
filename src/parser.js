'use strict';
// Only parse in an inert template in the local UI. Never insert a remote node into the live document.
const Tieba = (() => {
  const root = 'https://tieba.baidu.com/';
  const all = (n, s) => [...n.querySelectorAll(s)];
  const attr = (n, k) => n?.getAttribute(k) || '';
  const str = x => String(x ?? '').trim();
  const num = x => Math.max(0, parseInt(x, 10) || 0);
  const val = (n, s) => str(n.querySelector(s)?.textContent);
  function fragment(s) {
    const t = document.createElement('template');
    t.innerHTML = s;
    return t.content;
  }
  function field(n, k = 'data-field') {
    try {return JSON.parse(attr(n, k)) || {}} catch {return {}}
  }
  function threadId(input) {
    input = str(input);
    if (/^[1-9]\d{0,17}$/.test(input)) return input;
    const m = input.match(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)*tieba\.baidu\.(?:com|cn)\/[^\s<>"'，。]*/i);
    if (!m || (m.index && /[a-z0-9_.-]/i.test(input[m.index-1]))) return '';
    const url = new URL('https://' + m[0].replace(/^https?:\/\//i,''));
    return url.pathname.match(/^\/p\/([1-9]\d{0,17})(?!\d)/i)?.[1] ||
      (url.searchParams.get('kz') || url.searchParams.get('tid') || '').match(/^[1-9]\d{0,17}(?!\d)/)?.[0] || '';
  }
  function urlOf(s) {
    if (!str(s) || /^(?:#|javascript:|data:|blob:|about:)/i.test(str(s))) return '';
    try {
      const u = new URL(s, root);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
      if (/\.(?:baidu\.com|bdstatic\.com|baidu\.cn|bcebos\.com)$/i.test(u.hostname)) u.protocol = 'https:';
      return u.href;
    } catch {return ''}
  }
  function rich(node) {
    const parts = [];
    function add(text) {
      const last = parts.at(-1);
      if (last?.type === 'text') last.text += text;
      else if (text) parts.push({type:'text',text});
    }
    function newline() {
      if (parts.length && !parts.at(-1).text?.endsWith('\n')) add('\n');
    }
    function walk(n) {
      if (n.nodeType === 3) {add(n.nodeValue.replace(/\s*\r?\n\s*/g,' ').replace(/ {6,}/g,' '));return}
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1) {
        if (n.matches('script,style,button,noscript,iframe,.post-tail-wrap,.j_floor_panel,.lzl_wrap,#diversBanner,.fold_btn,.j_expand,.j_post_fold,.j_click_stats[style*="display:none"]')) return;
        if (n.tagName === 'BR') {add('\n');return}
        if (n.matches('img,.pb_img_item[data-url],video,audio,embed,object,.voice_content,.voice_player')) {
          let type = n.matches('img,.pb_img_item') ? 'image' : n.matches('audio,.voice_content,.voice_player') ? 'audio':'video';
          const alt = attr(n,'alt') || attr(n,'title');
          const emoji = type === 'image' && /smiley|emoticon|\/face\/|\/editor\/images|emoji/i.test(n.outerHTML);
          const candidates = [];
          function push(s) {
            const url = urlOf(s);
            if (url && !candidates.includes(url) && !/\/(?:blank|transparent|loading|spacer)\.(?:gif|png)(?:$|\?)/i.test(url)) candidates.push(url);
          }
          for (const k of ['data-original','data-actualsrc','data-original-url','bpic','data-src','data-url','data-video','data-tb-lazyload','original','src']) {
            const url = urlOf(attr(n,k));
            if (!url) continue;
            const u = new URL(url);
            if (type === 'image') {
              push(u.searchParams.get('src'));
              const file = u.pathname.match(/\/([a-f0-9]{24,64}\.(?:jpe?g|png|webp|gif|bmp|avif))$/i);
              if (file && /(?:^|\.)baidu\.com$/.test(u.hostname) && /\/forum\//i.test(u.pathname) && !/\/pic\/item\//i.test(u.pathname)) {
                push('https://tiebapic.baidu.com/forum/pic/item/' + file[1]);
              }
            }
            push(url);
          }
          for (const source of all(n,'source[src]')) push(attr(source,'src'));
          const poster = urlOf(attr(n,'poster'));
          if (poster) parts.push({type:'image',alt:'视频封面',urls:[poster]});
          parts.push({type,alt,emoji,urls:candidates});
          return;
        }
        if (n.tagName === 'A' && !n.querySelector('img,video,audio')) {
          const url = urlOf(attr(n,'href'));
          if (url) {parts.push({type:'link',url,text:str(n.textContent) || url});return}
        }
      }
      const block = /^(P|DIV|LI|BLOCKQUOTE|PRE)$/.test(n.tagName);
      if (block) newline();
      n.childNodes.forEach(walk);
      if (block) newline();
    }
    if (node) walk(node);
    if (parts[0]?.type === 'text') parts[0].text = parts[0].text.trimStart();
    if (parts.at(-1)?.type === 'text') parts.at(-1).text = parts.at(-1).text.trimEnd();
    return parts.filter(p => p.type !== 'text' || p.text);
  }
  const mediaName = {image:'图片',audio:'音频',video:'视频'};
  const plain = parts => parts.map(p => p.text ?? ('['+(p.alt || mediaName[p.type])+']')).join('').trim();
  function time(t) {
    if (/^\d{10}(\d{3})?$/.test(str(t))) {
      const ms = +t * (str(t).length === 10 ? 1000 : 1);
      return new Date(ms+8*3600000).toISOString().slice(0,19).replace('T',' ');
    }
    return str(t);
  }
  function item(id,author,when,body) {
    const parts = rich(body);
    const text = plain(parts);
    return {id:str(id),author:str(author) || '未知用户',time:time(when),text,parts};
  }
  function comment(n) {
    const f = field(n), d = field(n,'data-info');
    const name = val(n,'.lzl_cnt > a.at,.floor_footer_item .user_name').replace(/[:：]$/,'');
    return item(f.spid || d.pid || attr(n,'pid') || attr(n.querySelector('a[name]'),'name'),
      f.showname || name || f.user_name || d.un, f.now_time || val(n,'.lzl_time,.floor_time'),
      n.querySelector('.lzl_content_main,.floor_content'));
  }
  const replies = n => all(n,'.lzl_single_post,.j_lzl_s_p,.list_item_floor').map(comment);
  function parseComments(html) {
    const doc = fragment(html);
    const pager = field(doc.querySelector('.lzl_li_pager,.j_lzl_l_p'));
    const last = Math.max(0,...all(doc,'.j_pager a').map(a=>num(attr(a,'href').replace(/^.*#/,'')) || num(a.textContent)));
    return {replies:replies(doc),pages:Math.max(num(pager.total_page), last),count:num(pager.total_num)};
  }
  function totalComments(raw) {
    const result = JSON.parse(raw);
    if (+result.errno || !result.data?.comment_list) throw Error('没有返回楼中楼数据');
    const map = new Map(), users = result.data.user_list || {};
    for (const [id, rec] of Object.entries(result.data.comment_list)) {
      const list = (rec.comment_info || []).map(c=>{
        const u = users[c.user_id] || {};
        return item(c.comment_id || c.spid,c.show_nickname || u.display_name || u.show_nickname || c.username || u.user_name,
                    c.now_time || c.create_time,fragment(str(c.content)));
      });
      map.set(str(rec.post_id || rec.comment_info?.[0]?.post_id || id),{count:num(rec.comment_num),replies:list});
    }
    return map;
  }
  // Desktop virtual lists recycle DOM nodes. Read the structured post fields the page renders.
  function modern(data,doc) {
    const thread=data.thread||{}, info=data.page||{}, userMap=new Map();
    for (const u of [thread.author,...Object.values(data.user_list||{})]) {
      if (u?.id)userMap.set(str(u.id),str(u.name_show||u.name||u.nick_name));
    }
    function block(c) {
      const type=num(c.type),text=str(c.text),link=urlOf(c.link||c.url);
      if(type===2) {
        const icon=/^image_emoticon\w*$/.test(text)?'https://tb2.bdstatic.com/tb/editor/images/client/'+text+'.png':'';
        const urls=[...new Set([urlOf(c.src),urlOf(c.cdn_src),icon].filter(Boolean))];
        if(urls.length)return {type:'image',alt:c.c||text,emoji:true,urls};
      }
      if(type===3 || c.origin_src || c.big_cdn_src) {
        const urls=[...new Set([c.origin_src,c.big_cdn_src,c.cdn_src,c.src,c.cdn_src_active].map(urlOf).filter(Boolean))];
        return {type:'image',emoji:false,alt:'',urls};
      }
      if(type===5 || type===10 || c.video_url || c.voice_url) {
        const urls=[...new Set([c.video_url,c.voice_url,c.link,c.url,c.src].map(urlOf).filter(Boolean))];
        return {type:type===10||c.voice_url?'audio':'video',alt:text,urls};
      }
      if(link)return {type:'link',url:link,text:text||link};
      return {type:'text',text:String(c.text??c.c??(type===0?'':'[网页附件 '+type+']'))};
    }
    function row(p) {
      const parts=(Array.isArray(p.content)?p.content:[]).map(block);
      const author=userMap.get(str(p.author_id))||p.author?.name_show||p.author?.name||'未知用户';
      return {id:str(p.id),author,authorId:str(p.author_id),time:time(p.time),parts,text:plain(parts)};
    }
    const posts=[], ids=new Set();
    for(const p of [data.first_floor,...data.post_list]) {
      if(!p?.id || ids.has(str(p.id)) || !p.floor || (num(info.current_page)>1 && num(p.floor)===1))continue;
      ids.add(str(p.id));
      const replies=(p.sub_post_list?.sub_post_list||[]).map(row);
      posts.push({...row(p),floor:num(p.floor),isOP:num(p.floor)===1 || (!!thread.author?.id && str(p.author_id)===str(thread.author.id)),
        replies,expected:Math.max(num(p.sub_post_number),replies.length)});
    }
    const guarded=!!doc.querySelector('.login-guard-mask,.pc-pb-comments-login-guard') || data.is_partial_visible==1;
    return {posts,modern:true,guarded,title:str(thread.title || data.first_floor?.title || val(doc,'.pc-pb-title')),
      forum:str(data.forum?.name),fid:str(data.forum?.id),tid:str(thread.id),pages:Math.max(1,num(info.total_page)),
      current:num(info.current_page),knownPageCount:!!num(info.total_page),pageSize:15,mobile:false,
      declared:num(thread.valid_post_num),folded:num(data.fold_comment_num)};
  }
  function modernDOM(doc) {
    const first=doc.querySelector('.pc-pb-box .image-text');
    const posts=[];
    function read(n,main=false) {
      const content=n.querySelector(main?'.pb-content-wrap':'.comment-content .pb-rich-text,.comment-content');
      const desc=all(n,'.comment-desc-left span').map(x=>str(x.textContent));
      return item(attr(n,'data-id'),val(n,'.head-name'),main?val(n,'.post-num'):desc.find(s=>!s.includes('楼')),content);
    }
    if(first)posts.push({...read(first,true),floor:1,isOP:true,expected:0,replies:[]});
    for(const n of all(doc,'.pb-comment-item')) {
      const floor=num(val(n,'.comment-desc-left').match(/(\d+)\s*楼/)?.[1]);
      const rows=all(n,'.pb-lzl-item').map(sub=>read(sub));
      const more=num(val(n,'.show-more-lzl').match(/\d+/)?.[0]);
      posts.push({...read(n),floor:floor||null,isOP:!!n.querySelector('.author-tag,.lz-tag'),expected:rows.length+more,replies:rows});
    }
    return {posts,modern:true,guarded:!!doc.querySelector('.login-guard-mask'),domOnly:true,
      title:val(doc,'.pc-pb-title')||val(doc,'title').replace(/-百度贴吧$/,''),forum:val(doc,'.forum-name-main'),fid:'',tid:'',
      pages:1,current:0,knownPageCount:false,pageSize:15,mobile:false};
  }
  function page(html,meta={},packet=null) {
    const doc = fragment(html);
    if(packet) {
      try {
        const data=JSON.parse(packet);
        if(Array.isArray(data.post_list)) {
          const result=modern(data,doc);
          if(result.posts.length)return result;
        }
      }catch{/* Unknown response layout: keep visible DOM content. */}
    }
    if(doc.querySelector('.pc-pb-box .image-text,.pc-pb-box .pb-comment-item'))return modernDOM(doc);
    const scripts = all(doc,'script:not([src])').map(s=>s.textContent).join('\n');
    const cfg = scripts.match(/(?:\bpage\b|["']page["'])\s*[:=]\s*\{([^{}]{0,1200}?\btotal_page\b[^{}]{0,800})\}/i)?.[1] || '';
    const total = num(cfg.match(/\btotal_page["']?\s*:\s*["']?(\d+)/)?.[1]);
    const current = num(cfg.match(/\bcurrent_page["']?\s*:\s*["']?(\d+)/)?.[1]);
    const pn = num(val(doc,'.l_pager .tP,.l_pager .cur,.pager .cur'));
    const pageNums = all(doc,'.l_pager a,.pager a,.pb_list_pager a').filter(a=>!a.closest('.lzl_li_pager'))
      .map(a=>num(attr(a,'href').match(/[?&]pn=(\d+)/)?.[1]) || num(a.textContent));
    const bar = val(doc,'.l_reply_num,.core_title .p_favthr_main,.pb_footer');
    const declared = num(bar.replace(/[,，\s]/g,'').match(/共(\d+)页/)?.[1]);
    const pages = Math.max(1,total,num(meta.pages),declared,...pageNums);
    const forum = str(meta.forum || val(doc,'.card_title_fname,.card_title a.card_title_fname') ||
       scripts.match(/\bforum_name\s*:\s*["']([^"']+)/)?.[1]);
    const fid = str(meta.fid || scripts.match(/\b(?:fid|forum_id)["']?\s*:\s*["']?(\d+)/)?.[1] ||
      attr(doc.querySelector('a.j_report_btn'),'href').match(/[?&]fid=(\d+)/)?.[1]);
    const tid = str(meta.tid || scripts.match(/\bkz\s*:\s*["']?(\d+)/)?.[1]);
    const nodes = all(doc,'.l_post,.j_l_post,.post_list_item');
    let skipped = 0;
    const posts = [];
    for (const n of nodes) {
      const f = field(n), d = field(n,'data-info'), c = f.content || {}, a = f.author || {};
      const el = n.querySelector('.d_post_content,[id^="post_content_"],.list_main > .content,.content[lz]');
      const pid = str(c.post_id || d.pid || attr(n,'data-pid') || attr(n,'data-tid') || attr(el,'id').match(/\d+/)?.[0]);
      if (!el && !c.content && !pid) continue;
      if (!el && !c.content) skipped++;
      const tail = all(n,'.tail-info,.post-tail-wrap,.p_tail').map(x=>x.textContent).join(' ');
      const fn = num(c.post_no || d.floor_num || attr(n,'fn') || tail.match(/(\d+)\s*楼/)?.[1]);
      const name = a.user_nickname || a.show_nickname || d.name_show || val(n,'.d_name .p_author_name,.p_author_name,.list_item_top_name .user_name') || a.user_name || d.un;
      const date = c.date || c.create_time || val(n,'.list_item_time') ||
        tail.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d\d(?::\d\d)?)?/)?.[0];
      const post = item(pid,name,date,el || fragment(str(c.content)));
      const sub = replies(n);
      const hint = attr(n.querySelector('[data-list-count]'),'data-list-count') ||
        val(n,'.p_reply,.lzl_link_fold,.j_lzl_p').match(/[(（](\d+)[)）]/)?.[1];
      const count = Math.max(sub.length,num(c.comment_num),num(hint),num(field(n.querySelector('.lzl_li_pager')).total_num));
      posts.push({...post,floor:fn || null,isOP:fn===1 || attr(el,'lz')==='1' || !!n.querySelector('.louzhubiaoshi,.icon_lz,.p_author .d_lz') || a.is_lz==1,
        authorId:str(a.user_id || ''),expected:count,replies:sub});
    }
    const title = str(meta.title || attr(doc.querySelector('h1.core_title_txt'),'title') ||
      val(doc,'.core_title_txt,.post_title_embed,.thread_title') ||
      attr(doc.querySelector('meta[property="og:title"]'),'content') ||
      val(doc,'title').replace(/(?:【[^】]*吧】)?_百度贴吧.*$/,''));
    return {posts,title,forum,fid,tid,pages,current:num(meta.current)||current||pn,skipped,
      knownPageCount:!!(total || num(meta.pages) || declared || pageNums.length),
      mobile:!!doc.querySelector('.post_list_item'),pageSize:num(cfg.match(/page_size["']?\s*:\s*(\d+)/)?.[1]) || 30};
  }
  function merge(post,rows) {
    const byId = new Map();
    const key = r=>r.id || [r.author,r.time,r.text].join('\x00');
    for (const r of [...post.replies,...rows]) {
      const old = byId.get(key(r));
      if (old) {
        if (r.time.length>old.time.length) old.time=r.time;
        if (r.text && (!old.text || r.parts.length >= old.parts.length)) {old.text=r.text;old.parts=r.parts}
        if (old.author==='未知用户') old.author=r.author;
      } else byId.set(key(r),r);
    }
    post.replies = [...byId.values()].sort((a,b)=>a.id && b.id ? a.id.length-b.id.length || a.id.localeCompare(b.id) : 0);
  }
  return {threadId,page,parseComments,totalComments,merge,mediaName,urlOf};
})();
