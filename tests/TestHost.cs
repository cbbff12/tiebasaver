using System;
using System.IO;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Collections.Generic;
using Microsoft.Web.WebView2.Core;
namespace TieCang {
sealed partial class MainForm {
    bool closed;
    async void SetupTests() {
        Environment.ExitCode=1;
        // Serve a synthetic two-page virtual list locally to exercise the real WebView2 events.
        remote.AddWebResourceRequestedFilter("https://tieba.baidu.com/*",CoreWebView2WebResourceContext.All);
        remote.WebResourceRequested+=(s,e)=>{
            string address=e.Request.Uri;
            string result=null;string mime="text/html";
            if(address.StartsWith("https://tieba.baidu.com/p/1234567890?")) {
                result=@"<!doctype html><meta charset=utf-8><style>.pc-pb-box{height:320px;overflow:auto}.virtual-list-item{height:1400px}</style>
                   <div class='pc-pb-box'><div class='image-text'></div><div class='pc-pb-reply-list'>
                   <div class='virtual-list-item'><div class='pb-comment-item'></div></div></div></div>
                   <script>
                   const load=n=>fetch('/c/f/pb/page_pc?testpage='+n).then(r=>r.json());
                   load(1);
                   document.querySelector('.pc-pb-box').addEventListener('scroll',()=>load(2),{once:true});
                   </script>";
            } else if(address.StartsWith("https://tieba.baidu.com/c/f/pb/page_pc?testpage=")) {
                int n=address.EndsWith("1")?1:2;
                mime="application/json";
                result=Encode(new {
                    page=new{current_page=n,total_page=2},thread=new{id="1234567890",title="滚动分页",valid_post_num=3,author=new{id=5,name_show="楼主"}},
                    first_floor=new{id=3211,floor=1,author_id=5,time=1609459200,content=new[]{new{type=0,text="正文"}}},
                    user_list=new[]{new{id=8,name_show="其他用户"}},
                    post_list=new[]{new{id=3211+n,floor=1+n,author_id=8,time=1609459201+n,content=new[]{new{type=0,text="回复"+n}}}}
                });
            }
            if (result!=null)e.Response=remote.Environment.CreateWebResourceResponse(new MemoryStream(Program.Utf8.GetBytes(result)),200,"OK","Content-Type: "+mime+"; charset=utf-8\r\nCache-Control: no-store");
        };
        remote.NavigationCompleted+=(sender,e)=>{
            var address=new Uri(remote.Source);
            Console.WriteLine("Navigation "+(address.Scheme=="file"?"file":address.Host+address.AbsolutePath)+" HTTP "+e.HttpStatusCode+" "+e.WebErrorStatus+
               " verify="+remote.DocumentTitle.Contains("验证"));
        };
        ui.CoreWebView2.NavigationCompleted+=(s,e)=>Console.WriteLine("Local UI loaded " +e.IsSuccess+" "+ui.CoreWebView2.Source);
        await Task.Delay(240000);
        if(!closed){Console.Error.WriteLine("Test timeout");busy=false;Close();}
    }
    async Task Snapshot(CoreWebView2 view,string name) {
        await Task.Delay(350);
        using (var f=File.Create("build/"+name+".png"))
            await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,f);
    }
    async Task<object> TestAction(string op,Dictionary<string,string>a) {
        switch(op) {
        case "testInit":
            Console.WriteLine("Bridge ready");
            if(!Media.Allowed(new Uri("https://tiebapic.baidu.com/x")) ||
               Media.Allowed(new Uri("https://notbaidu.com/x")) ||
               Media.Allowed(new Uri("https://tiebapic.baidu.com.attacker.org/x")) ||
               Media.Extension(System.Text.Encoding.UTF8.GetBytes("<html>403</html>"),16,"image")!=null)
                throw new Exception("media validation failed");
            await Snapshot(ui.CoreWebView2,"ui");
            return new{samples=File.Exists("build/wap-page1.html.testdata"),live=Environment.GetCommandLineArgs().Contains("--live"),
                full=Environment.GetCommandLineArgs().Contains("--public"),multi=Environment.GetCommandLineArgs().Contains("--multi"),
                rangeTest=Environment.GetCommandLineArgs().Contains("--public-range")};
        case "testSample":
            if (!new[]{"wap-small.html","wap-page1.html","wap-page2.html","comment-page1.html","total-comment.json"}.Contains(a["file"]))throw new Exception();
            return File.ReadAllText("build/"+a["file"]+".testdata");
        case "testImage":
            var dir=Path.Combine(MakeDest(),"media");
            Directory.CreateDirectory(dir);
            using(var b=new Bitmap(52,52)){
                using(var g=Graphics.FromImage(b)){g.Clear(Color.CornflowerBlue);g.FillEllipse(Brushes.White,12,12,28,28);}
                b.Save(Path.Combine(dir,"abc.png"),System.Drawing.Imaging.ImageFormat.Png);
            }
            return "media/abc.png";
        case "testLog":Console.WriteLine(a["line"]);return true;
        case "testUI":await Snapshot(ui.CoreWebView2,"saved");return true;
        case "testRange":
            await Snapshot(ui.CoreWebView2,"range");
            if(!Path.GetFileName(dest).Contains("_2-3楼_"))throw new Exception("Range folder name");
            foreach(var name in new[]{"帖子.json","帖子.txt","阅读.html"}) {
                var text=File.ReadAllText(Path.Combine(dest,name));
                if(!text.Contains("第 2 楼至第 3 楼") || !text.Contains("回复1") || !text.Contains("回复2") || text.Contains("正文\"") || text.Contains("3211\""))
                    throw new Exception("Unexpected content for "+name);
            }
            Console.WriteLine("Range UI and all three exported formats passed");
            return true;
        case "testRead":
            var done=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            remote.NavigationCompleted+=(s,e)=>done.TrySetResult(e.IsSuccess);
            var file=new Uri(Path.Combine(dest,"阅读.html")).AbsoluteUri;
            remote.NavigationStarting+=(s,e)=>{if(e.Uri==file)e.Cancel=false;};
            panel.BringToFront();
            remote.Navigate(file);
            if(await Task.WhenAny(done.Task,Task.Delay(7000))!=done.Task || !await done.Task)throw new Exception("reader nav failed");
            await Snapshot(remote,"reader");
            string info=await remote.ExecuteScriptAsync(@"(()=>{
              const img=document.querySelector('article img');
              const result={count:document.querySelectorAll('article').length,images:img?.naturalWidth||0,bad:window.pwned||false};
              const input=document.getElementById('search');input.value='needle';input.oninput();
              result.filtered=document.querySelectorAll('article').length;
              document.getElementById('jump').value=4;document.getElementById('go').click();
              result.jumped=!!document.querySelector('#f4.focus');return result;
            })()");
            ui.BringToFront();return info;
        case "testDone":
            Console.WriteLine(a["line"]);Environment.ExitCode=a["line"]=="PASS"?0:1;
            closed=true;busy=false;BeginInvoke(new Action(Close));return true;
  }
        throw new Exception("Bad test method");
    }
}
}
