using System;
using System.IO;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Threading;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
namespace TieCang {
sealed partial class MainForm {
    // The current desktop site renders a virtual list. Keep the post response for this navigation
    // in memory only. The archive is built from an explicit selection of public post fields.
    readonly Dictionary<int,string> desktopData=new Dictionary<int,string>();
    int generation;
    async void PageResponse(object sender,CoreWebView2WebResourceResponseReceivedEventArgs e) {
        int current=generation;
        try {
            if(!busy || mobile || !IsTieba(e.Request.Uri) || new Uri(e.Request.Uri).AbsolutePath!="/c/f/pb/page_pc" ||
                e.Response.StatusCode!=200)return;
            using(var body=await e.Response.GetContentAsync()){
                if(body==null)return;
                using(var reader=new StreamReader(body)) {
                    string raw=await reader.ReadToEndAsync();
                    if(current==generation && busy && raw.Length<24*1024*1024 && raw.Contains("\"post_list\"")){
                        var page=Regex.Match(raw,"\"current_page\"\\s*:\\s*\"?(\\d+)");
                        int n;
                        if(!int.TryParse(page.Groups[1].Value,out n)) n=1;
                        desktopData[n]=raw;
                    }
                }
            }
        } catch(Exception) { /* DOM and mobile parsing remain available. */ }
    }
    void SetMode(bool useMobile) {
        mobile=useMobile;
        remote.Settings.UserAgent=mobile ?
          "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36" : normalUA;
    }
    async Task Navigate(string url,CancellationToken ct) {
        var ready=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        ulong nav=0;
        EventHandler<CoreWebView2NavigationStartingEventArgs> start=(s,e)=>{if(e.Uri==url || nav==0)nav=e.NavigationId;};
        EventHandler<CoreWebView2DOMContentLoadedEventArgs> loaded=(s,e)=>{if(nav==e.NavigationId)ready.TrySetResult(true);};
        EventHandler<CoreWebView2NavigationCompletedEventArgs> done=(s,e)=>{
            if(nav==e.NavigationId && !e.IsSuccess && e.HttpStatusCode==0 && e.WebErrorStatus!=CoreWebView2WebErrorStatus.OperationCanceled)
                ready.TrySetException(new Exception("无法打开贴吧网页，请检查网络连接。"+e.WebErrorStatus));
        };
        remote.NavigationStarting+=start;
        remote.DOMContentLoaded+=loaded;
        remote.NavigationCompleted+=done;
        try{
            remote.Navigate(url);
            if(await Task.WhenAny(ready.Task,Task.Delay(30000,ct))!=ready.Task) {
                remote.Stop();ct.ThrowIfCancellationRequested();throw new Exception("等待贴吧网页超时，请检查网络后再试");
            }
            await ready.Task;
        } finally {
            remote.NavigationStarting-=start;
            remote.DOMContentLoaded-=loaded;
            remote.NavigationCompleted-=done;
        }
    }
    async Task<bool> ScrollDesktop(int page,CancellationToken ct) {
        if (!IsTieba(remote.Source) || new Uri(remote.Source).AbsolutePath!="/p/"+tid)return false;
        if (desktopData.ContainsKey(page))return true;
        // A signed-in desktop list may use infinite scrolling instead of numbered links.
        string moved=await remote.ExecuteScriptAsync(@"(()=>{
          if(document.querySelector('.login-guard-mask,.pc-pb-comments-login-guard'))return false;
          const last=document.querySelector('.pc-pb-reply-list .virtual-list-item:last-child');
          if(!last)return false;
          last.scrollIntoView({block:'end',behavior:'instant'});
          for(let el=last.parentElement;el;el=el.parentElement) {
            if(el.scrollHeight>el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)){
              el.scrollTop=el.scrollHeight;break;
            }
          }
          return true;
        })()");
        if(moved!="true")return false;
        for(int i=0;i<24;i++){
            await Task.Delay(300,ct);
            if (desktopData.ContainsKey(page))return true;
            if(!IsTieba(remote.Source))return true;
        }
        return false;
    }
    async Task<object> ReadPage(int page,bool useMobile,int size,bool reuse,CancellationToken ct) {
        ct.ThrowIfCancellationRequested();
        if (page<1 || page>1000000 || size<1 || size>1000) throw new Exception("无效的分页数据");
        string url=useMobile ? Root+"mo/q/m?kz="+tid+"&pn="+((page-1)*size) : Root+"p/"+tid+"?pn="+page+"&see_lz=0";
        SetMode(useMobile);
        bool here=reuse && IsTieba(remote.Source) && Regex.IsMatch(remote.Source,@"(?:/p/|[?&]kz=)"+tid+@"(?:[?&#/]|$)")
            && await remote.ExecuteScriptAsync("!!document.querySelector('.l_post,.post_list_item,.j_l_post,.pc-pb-reply-list,.image-text')")=="true";
        if(!here && !reuse && !useMobile && page>1)here=await ScrollDesktop(page,ct);
        if(!here) {generation++;desktopData.Clear();await Navigate(url,ct);}
        for(int i=0;i<15;i++){
            await Task.Delay(i==0?550:380,ct);
            if (!IsTieba(remote.Source)) return new {blocked=true,html="",title="需要在百度页面完成验证或登录"};
            var status=await remote.ExecuteScriptAsync(@"(() => {
              if(document.querySelector('.l_post,.post_list_item,.j_l_post'))return 'ok';
              if(document.querySelector('.pc-pb-box .image-text,.pc-pb-box .pb-comment-item,.pc-pb-box .pc-pb-title'))return 'modern';
              const s=document.title+' '+(document.body?.innerText||'').slice(0,900);
              if(/安全验证|完成验证|访问过于频繁|验证码|登录后查看|请先登录/.test(s))return 'verify';
              if(/帖子不存在|帖子已被删除|贴子不存在|帖子被删|帖子已删除|无法浏览|贴子已被删除/.test(s))return 'lost';
              return 'wait'
            })()");
            if(status=="\"modern\"" && ((desktopData.ContainsKey(page) && i>=1) || i>=6))break;
            if(status=="\"verify\"" && i>=2 && !desktopData.ContainsKey(page)) return new {blocked=true,html="",title="百度要求安全验证或登录"};
            if(status=="\"lost\"") return new {blocked=false,html="",lost=true,title="帖子已被删除，或当前账号无法浏览"};
            if(status=="\"ok\"")break;
        }
        ct.ThrowIfCancellationRequested();
        if (!IsTieba(remote.Source))return new {blocked=true,html="",title="请先登录或验证"};
        if(page>1 && !useMobile && desktopData.Count>0 && !desktopData.ContainsKey(page))
            throw new Exception("贴吧未返回所需页码，可能需要先登录再读取后续回复");
        string html=json.Deserialize<string>(await remote.ExecuteScriptAsync("document.documentElement.outerHTML"))??"";
        string meta=await remote.ExecuteScriptAsync(@"(() => {
          const d=window.PageData||{},p=d.pager||{},f=d.forum||{},t=d.thread||{};
          return {pages:Number(p.total_page||p.totalPage)||0,current:Number(p.cur_page||p.current_page)||0,
            fid:String(f.id||f.forum_id||''),forum:String(f.name||''),title:String(t.title||''),tid:String(t.thread_id||t.id||'')};
        })()");
        string packet;
        desktopData.TryGetValue(page,out packet);
        desktopData.Remove(page);
        return new {html,meta,packet,blocked=false,title="网页没有可识别的楼层，请检查链接、登录状态或切换网页版"};
    }

    // The site control has no native bridge. Only read the result of this same-origin request.
    async Task<string> FetchComments(string url,CancellationToken ct) {
        ct.ThrowIfCancellationRequested();
        if(!IsTieba(remote.Source)) throw new Exception("贴吧页面已离开，无法继续读取楼中楼");
        var key="__tc_"+Guid.NewGuid().ToString("N");
        var prop="window."+key;
        string js=@"(() => {
        const name='"+key+@"';
        window[name]=null;
        fetch("+Encode(url)+@",{credentials:'same-origin',redirect:'follow',signal:AbortSignal.timeout(18000)})
        .then(async r=>{
          if(!r.ok) return '!HTTP '+r.status;
          const b=await r.arrayBuffer();
          let t=new TextDecoder().decode(b);
          if(t.includes('\uFFFD') && /gbk|gb2312/i.test(r.headers.get('content-type')))t=new TextDecoder('gb18030').decode(b);
          if(/<title[^>]*>\s*百度安全验证/.test(t))return '!HTTP 403';
          return t;
        }).then(t=>window[name]=t).catch(e=>window[name]='!楼中楼请求失败。'+e.message);
        return true})()";
        if (await remote.ExecuteScriptAsync(js)!="true") throw new Exception("无法加载楼中楼");
        for(int i=0;i<85;i++){
            await Task.Delay(240,ct);
            string value=await remote.ExecuteScriptAsync("(()=>{const t="+prop+";if(t!=null)delete "+prop+";return t})()");
            if(value=="null") continue;
            string text=json.Deserialize<string>(value)??"";
            if(text.StartsWith("!")) throw new Exception(text.Substring(1));
            return text;
        }
        throw new Exception("楼中楼加载超时");
    }
}
}
