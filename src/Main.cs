using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Diagnostics;
using System.Web.Script.Serialization;
using System.Text.RegularExpressions;
using System.Linq;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
[assembly: AssemblyTitle("帖藏 · 百度贴吧帖子保存工具")]
[assembly: AssemblyProduct("帖藏")]
[assembly: AssemblyVersion("1.1.0.0")]
namespace TieCang {
static class Program {
    public static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TieCang");
    internal static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    internal static byte[] Bytes(string name) {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (var m = new MemoryStream()) {s.CopyTo(m); return m.ToArray();}
    }
    internal static string Resource(string name) => Utf8.GetString(Bytes(name));
    [STAThread] static int Main() {
        try {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            AppDomain.CurrentDomain.AssemblyResolve += (s,e) => {
                string n = new AssemblyName(e.Name).Name;
                if (n == "Microsoft.Web.WebView2.Core" || n == "Microsoft.Web.WebView2.WinForms")
                    return Assembly.Load(Bytes(n + ".dll"));
                return null;
            };
            return Run();
        } catch(Exception ex) {Failure(ex);return 1;}
    }
    internal static void Failure(Exception ex) {
#if TEST
        Console.Error.WriteLine(ex);
        Environment.ExitCode = 1;
#else
        MessageBox.Show("程序启动失败，请确认电脑已安装 Microsoft Edge WebView2 运行时。\n\n" + ex.Message,
                        "帖藏",MessageBoxButtons.OK,MessageBoxIcon.Error);
#endif
    }
    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    static int Run() {
        string lib = Path.Combine(Home,"runtime-1.0.4370.26");
        Directory.CreateDirectory(lib);
        foreach (var name in new[]{"WebView2Loader.dll","LICENSE.txt","NOTICE.txt"}) {
            var path=Path.Combine(lib,name);
            byte[] bytes=Bytes(name);
            if (!File.Exists(path) || !File.ReadAllBytes(path).SequenceEqual(bytes)) File.WriteAllBytes(path,bytes);
        }
        CoreWebView2Environment.SetLoaderDllFolderPath(lib);
        Application.Run(new MainForm());
        return Environment.ExitCode;
    }
}

sealed partial class MainForm : Form {
    readonly WebView2 ui = new WebView2 { Dock=DockStyle.Fill };
    readonly WebView2 site = new WebView2 { Dock=DockStyle.Fill };
    readonly Panel panel = new Panel {Dock=DockStyle.Fill};
    readonly Label pageLabel = new Label {AutoEllipsis=true, Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleLeft};
    readonly Button resume = new Button{ Text="完成并返回", Dock=DockStyle.Right,Width=138,FlatStyle=FlatStyle.Flat,ForeColor=Color.White,BackColor=Color.FromArgb(30,89,202)};
    readonly Button back = new Button{ Text="取消", Dock=DockStyle.Right,Width=72,FlatStyle=FlatStyle.Flat};
    readonly JavaScriptSerializer json = new JavaScriptSerializer{ MaxJsonLength=int.MaxValue,RecursionLimit=90 };
    readonly string cfg = Path.Combine(Program.Home,"destination.txt");
    string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"贴吧存档");
    string dest, tid, rangeSuffix;
    bool busy, mobile;
    CancellationTokenSource cancel = new CancellationTokenSource();
    TaskCompletionSource<bool> manual;
    string normalUA;
    CoreWebView2 remote => site.CoreWebView2;
    const string Root = "https://tieba.baidu.com/";
    public MainForm() {
        Text = "帖藏  ·  百度贴吧帖子保存工具";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI",10F);
        BackColor = Color.White;
        AutoScaleMode=AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96,96);
        MinimumSize = new Size(704,620);
        ClientSize = new Size(852,680);
        using (var g = CreateGraphics()) {
            float scale = g.DpiX / 96;
            var area = Screen.FromControl(this).WorkingArea;
            Size = new Size(Math.Min((int)(868 * scale),area.Width),Math.Min((int)(772 * scale),area.Height));
        }
        var bar = new Panel {Dock=DockStyle.Top, Height=54, Padding=new Padding(12,7,12,7)};
        var reload = new Button{Text="刷新",Dock=DockStyle.Right,Width=68,FlatStyle=FlatStyle.Flat};
        resume.FlatAppearance.BorderSize = reload.FlatAppearance.BorderSize = back.FlatAppearance.BorderSize = 0;
        bar.Controls.Add(pageLabel); bar.Controls.Add(back); bar.Controls.Add(reload); bar.Controls.Add(resume);
        panel.Controls.Add(site);panel.Controls.Add(bar);
        Controls.Add(panel);Controls.Add(ui);ui.BringToFront();
        resume.Click += (s,e)=>EndManual(true);
        back.Click += (s,e)=>EndManual(false);
        reload.Click += (s,e)=>remote.Reload();
        Shown += Start;
        FormClosing += (s,e)=>{
            if (manual!=null && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;EndManual(false);return;}
            if (busy && e.CloseReason==CloseReason.UserClosing) {
                e.Cancel=true;
                ui.CoreWebView2.PostWebMessageAsJson("{\"stop\":true}");
            } else cancel.Cancel();
        };
#if TEST
        ShowInTaskbar=false; Opacity=0; StartPosition=FormStartPosition.Manual; Location=new Point(-2400,0);
#endif
    }
    async void Start(object sender, EventArgs e) {
        try {
            if (File.Exists(cfg) && Directory.Exists(File.ReadAllText(cfg))) folder=File.ReadAllText(cfg);
            var profile=Path.Combine(Program.Home,"Browser");
#if TEST
            profile=Path.GetFullPath("build/test-profile");
            folder=Path.GetFullPath("build/test-output");
#endif
            var env=await CoreWebView2Environment.CreateAsync(null,profile);
            await ui.EnsureCoreWebView2Async(env);
            await site.EnsureCoreWebView2Async(env);
            normalUA=remote.Settings.UserAgent;
            remote.Settings.IsWebMessageEnabled=false;
            remote.Settings.AreHostObjectsAllowed=false;
            remote.Settings.IsPasswordAutosaveEnabled=false;
            remote.Settings.IsGeneralAutofillEnabled=false;
            remote.Settings.AreDefaultScriptDialogsEnabled=false;
            remote.Settings.AreDevToolsEnabled=false;
            remote.Settings.IsStatusBarEnabled=false;
            remote.WebResourceResponseReceived+=PageResponse;
            remote.NavigationStarting+=(s,a)=>{if(!Baidu(a.Uri) && a.Uri!="about:blank") a.Cancel=true;};
            remote.NewWindowRequested+=(s,a)=>{a.Handled=true; if(manual!=null && Baidu(a.Uri)) remote.Navigate(a.Uri);};
            remote.DownloadStarting+=(s,a)=>a.Cancel=true;
            remote.LaunchingExternalUriScheme+=(s,a)=>a.Cancel=true;
            remote.PermissionRequested+=(s,a)=>a.State=CoreWebView2PermissionState.Deny;
            var local=ui.CoreWebView2;
            local.Settings.AreDefaultContextMenusEnabled=false;
            local.Settings.AreDevToolsEnabled=false;
            local.Settings.AreHostObjectsAllowed=false;
            local.Settings.IsStatusBarEnabled=false;
            local.Settings.AreBrowserAcceleratorKeysEnabled=false;
            local.NewWindowRequested+=(s,a)=>a.Handled=true;
            local.NavigationStarting+=(s,a)=>{if(a.Uri!="about:blank" && !a.Uri.StartsWith("data:text/html"))a.Cancel=true;};
            local.WebMessageReceived+=OnRequest;
            string html=Program.Resource("app.html").Replace("/*PARSER*/",Program.Resource("parser.js"))
                .Replace("/*COLLECT*/",Program.Resource("collect.js"));
#if TEST
            html=html.Replace("/*TEST*/",Program.Resource("tests.js"));
            SetupTests();
#endif
            local.NavigateToString(html);
        } catch(Exception ex) {Program.Failure(ex);busy=false;Close();}
    }
    static bool Baidu(string s) {
        Uri u;
        return Uri.TryCreate(s,UriKind.Absolute,out u) && u.Scheme=="https" && u.IsDefaultPort &&
            (u.Host.EndsWith(".baidu.com",StringComparison.OrdinalIgnoreCase) || u.Host=="baidu.com");
    }
    static bool IsTieba(string s) {
        Uri u;
        return Uri.TryCreate(s,UriKind.Absolute,out u) && u.Scheme=="https" && u.Host=="tieba.baidu.com" && u.IsDefaultPort;
    }
    void EndManual(bool ok) {
        if(manual==null) return;
        ui.BringToFront(); ui.Focus();
        var t=manual;manual=null; t.TrySetResult(ok);
    }
    Task<bool> ShowSite(bool verify) {
        if (manual!=null) return manual.Task;
        pageLabel.Text=verify ? "请在百度页面完成验证或登录，看到帖子后点右侧按钮" : "百度贴吧   /   登录状态仅保留在本机，完成后返回";
        resume.Text=verify ? "完成，继续保存" : "完成并返回";
        manual = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        panel.BringToFront(); site.Focus();
        return manual.Task;
    }
    string Encode(object o)=>json.Serialize(o);
    async void OnRequest(object sender,CoreWebView2WebMessageReceivedEventArgs e) {
        if (IsDisposed || e.Source!="about:blank") return;
        int seq=0;
        string reply;
        try {
            var a=json.Deserialize<Dictionary<string,string>>(e.WebMessageAsJson);
            seq=int.Parse(a["seq"]);
            var result=await Dispatch(a["op"],a);
            reply=Encode(new {seq,result});
        } catch (Exception ex) {
            reply=Encode(new {seq,error=ex is OperationCanceledException ? "已停止" : ex.Message});
        }
        if(!IsDisposed && ui.CoreWebView2!=null) ui.CoreWebView2.PostWebMessageAsJson(reply);
    }
    static string Digits(string input) {
        if (!Regex.IsMatch(input,@"^[1-9]\d{0,17}$")) throw new Exception("无效的帖子或楼层编号");
        return input;
    }
    string MakeDest() {
        if(dest==null) {
            string stem = Path.Combine(folder,"帖子_"+tid+rangeSuffix+"_"+DateTime.Now.ToString("yyyyMMdd_HHmmss"));
            dest=stem; int i=1;
            while(Directory.Exists(dest)) dest=stem+"_"+(++i);
            Directory.CreateDirectory(dest);
        }
        return dest;
    }
    static void OpenPath(string p) => Process.Start(new ProcessStartInfo(p){UseShellExecute=true});
    async Task<object> Dispatch(string op,Dictionary<string,string> a) {
#if TEST
        if (op.StartsWith("test")) return await TestAction(op,a);
#endif
        switch(op){
            case "init":return folder;
            case "paste":return Clipboard.ContainsText()?Clipboard.GetText():"";
            case "choose":
                if (!busy) using(var d=new FolderBrowserDialog{Description="选择存放帖子存档的文件夹",SelectedPath=Directory.Exists(folder)?folder:Path.GetDirectoryName(folder)}) {
                    if(d.ShowDialog(this)==DialogResult.OK){
                        folder=d.SelectedPath;
                        File.WriteAllText(cfg,folder,Program.Utf8);
                        dest=null;
                    }
                }
                return folder;
            case "login":
                if (busy) return false;
                SetMode(false);
                remote.Navigate(Root);
                return await ShowSite(false);
            case "folder":
                string p=dest??folder; Directory.CreateDirectory(p);OpenPath(p);return true;
            case "reader":
                if (dest!=null && File.Exists(Path.Combine(dest,"阅读.html"))) OpenPath(Path.Combine(dest,"阅读.html"));
                return true;
            case "begin":
                if (busy) throw new Exception("请先结束上一次保存");
                tid=Digits(a["tid"]); dest=null;
                rangeSuffix="";
                if(a.TryGetValue("from",out string from) && from.Length>0) {
                    string to=string.IsNullOrEmpty(a["to"])?"末":Digits(a["to"]);
                    rangeSuffix="_"+Digits(from)+(from==to?"":"-"+to)+"楼";
                }
                Directory.CreateDirectory(folder);
                cancel.Dispose();cancel=new CancellationTokenSource();busy=true;
                return true;
            case "stop":
                if(busy) {cancel.Cancel();remote.Stop();EndManual(false);}
                return true;
            case "finish":
                busy=false;
                generation++;desktopData.Clear();
                if (remote.Source!="about:blank") remote.Navigate("about:blank");
                return true;
        }
        if (!busy) throw new Exception("请先开始保存");
        var token=cancel.Token;
        switch(op) {
            case "page":return await ReadPage(int.Parse(a["page"]),a["mode"]=="mobile",int.Parse(a["size"]),false,token);
            case "verify":
                if(!await ShowSite(true)) throw new OperationCanceledException();
                return await ReadPage(int.Parse(a["page"]),mobile,int.Parse(a["size"]),true,token);
            case "comments":
                // Both reply endpoints belong to Tieba's desktop site, including after a mobile page.
                if (mobile) SetMode(false);
                string url=string.IsNullOrEmpty(a["pid"]) ?
                    Root+"p/totalComment?tid="+tid+"&fid="+Digits(a["fid"])+"&pn="+Digits(a["page"])+"&see_lz=0&is_show_fold=1" :
                    Root+"p/comment?tid="+tid+"&pid="+Digits(a["pid"])+"&pn="+Digits(a["page"])+"&t="+DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                return await FetchComments(url,token);
            case "media":
                token.ThrowIfCancellationRequested();
                return await Media.Download(a["url"],a["type"],MakeDest(),tid,normalUA,token);
            case "checkpoint":
                var path=Path.Combine(MakeDest(),"进度");
                string num=Digits(a["page"]),body=a["data"];
                await Task.Run(()=>{Directory.CreateDirectory(path); Atomic(Path.Combine(path,num+".json"),body,false);});
                return true;
            case "save":
                string dir=MakeDest();
                await Task.Run(()=>{
                    Atomic(Path.Combine(dir,"帖子.json"),a["data"],false);
                    Atomic(Path.Combine(dir,"帖子.txt"),a["text"],true);
                    var safe=a["data"].Replace("<","\\u003c").Replace(">","\\u003e").Replace("&","\\u0026");
                    Atomic(Path.Combine(dir,"阅读.html"),Program.Resource("reader.html").Replace("/*ARCHIVE*/",safe),false);
                    var progress=Path.Combine(dir,"进度");
                    if(Directory.Exists(progress)) {
                        foreach(var page in a["checkpoints"].Split(',')) {
                            if(Regex.IsMatch(page,@"^\d+$")) File.Delete(Path.Combine(progress,page+".json"));
                        }
                        if (!Directory.EnumerateFileSystemEntries(progress).Any()) Directory.Delete(progress);
                    }
                });
                return dir;
        }
        throw new Exception("未知操作");
    }
    static void Atomic(string path,string value,bool bom) {
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            File.WriteAllText(temp,value,new UTF8Encoding(bom));
            if(File.Exists(path)) File.Replace(temp,path,null); else File.Move(temp,path);
        } finally {if(File.Exists(temp)) File.Delete(temp);}
    }
}
}
