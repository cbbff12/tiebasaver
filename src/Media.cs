using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Linq;
using System.Security.Cryptography;

namespace TieCang {
static class Media {
    static readonly HttpClient client = new HttpClient(new HttpClientHandler{
        AllowAutoRedirect=false,UseCookies=false,AutomaticDecompression=DecompressionMethods.GZip|DecompressionMethods.Deflate
    }){Timeout=TimeSpan.FromSeconds(40)};
    static readonly string[] Domains = {".baidu.com",".bdstatic.com",".baidu.cn",".bcebos.com",".baidubce.com",".baiducontent.com",".baiduimg.com",".baidupcs.com",".bdimg.com",".baidustatic.com"};
    internal static bool Allowed(Uri uri) => uri!=null && uri.IsAbsoluteUri && uri.Scheme=="https" &&
        uri.IsDefaultPort && uri.UserInfo=="" && Domains.Any(d=>uri.IdnHost.EndsWith(d,StringComparison.OrdinalIgnoreCase));
    internal static string Extension(byte[] b,int n,string type) {
        if(n<8) return null;
        var h=Encoding.ASCII.GetString(b,0,Math.Min(n,32));
        if(type=="image") {
            if(b[0]==0xff && b[1]==0xd8 && b[2]==0xff)return ".jpg";
            if(b[0]==137 && h.Substring(1,3)=="PNG")return ".png";
            if(h.StartsWith("GIF8"))return ".gif";
            if(h.StartsWith("RIFF") && h.Contains("WEBP"))return ".webp";
            if(h.StartsWith("BM"))return ".bmp";
            if(h.Contains("ftypavif") || h.Contains("ftypavis"))return ".avif";
        } else if(type=="audio" || type=="video") {
            if(h.Contains("ftyp"))return type=="audio"?".m4a":".mp4";
            if(h.StartsWith("ID3") || (b[0]==255 && (b[1]&224)==224))return ".mp3";
            if(h.StartsWith("OggS"))return ".ogg";
            if(h.StartsWith("RIFF") && h.Contains("WAVE"))return ".wav";
            if(h.StartsWith("#!AMR"))return ".amr";
            if(b[0]==26 && b[1]==69 && b[2]==223 && b[3]==163)return ".webm";
        }
        return null;
    }
    internal static async Task<string> Download(string src,string type,string root,string tid,string ua,CancellationToken stop) {
        if(type!="image" && type!="audio" && type!="video") throw new Exception("未知文件类型");
        var uri=new Uri(src);
        string dir=Path.Combine(root,"media");
        string name;
        using(var sha=SHA256.Create())name=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(src))).Replace("-","").Substring(0,24).ToLowerInvariant();
        Directory.CreateDirectory(dir);
        for(int i=0;i<4;i++){
            if(!Allowed(uri)) throw new Exception("非百度资源，仅保留链接");
            using (var req=new HttpRequestMessage(HttpMethod.Get,uri))
            using (var linked=CancellationTokenSource.CreateLinkedTokenSource(stop)) {
                linked.CancelAfter(TimeSpan.FromSeconds(type=="image"?55:600));
                var ct=linked.Token;
                req.Headers.TryAddWithoutValidation("User-Agent",ua);
                req.Headers.Referrer=new Uri("https://tieba.baidu.com/p/"+tid);
                using(var res=await client.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,ct).ConfigureAwait(false)) {
                    int status=(int)res.StatusCode;
                    if(status>=300 && status<400 && res.Headers.Location!=null) {
                        uri=new Uri(uri,res.Headers.Location);continue;
                    }
                    if(!res.IsSuccessStatusCode)throw new Exception("HTTP "+status);
                    const long Max=1024L*1024*1024;
                    if(res.Content.Headers.ContentLength>Max)throw new Exception("单个文件超过 1 GB");
                    var buf=new byte[65536];
                    string part=Path.Combine(dir,Guid.NewGuid().ToString("N")+".part");
                    using(var input=await res.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using(ct.Register(()=>input.Dispose())) {
                        int n=0,read;
                        while(n<32 && (read=await input.ReadAsync(buf,n,buf.Length-n,ct).ConfigureAwait(false))!=0)n+=read;
                        string ext=Extension(buf,n,type);
                        if(ext==null) throw new Exception("响应不是可识别的媒体文件");
                        string filename=name+ext, dest=Path.Combine(dir,filename);
                        try {
                            using (var file=new FileStream(part,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true)){
                                do {
                                    await file.WriteAsync(buf,0,n,ct).ConfigureAwait(false);
                                    if(file.Length>Max)throw new Exception("单个文件超过 1 GB");
                                } while((n=await input.ReadAsync(buf,0,buf.Length,ct).ConfigureAwait(false))>0);
                                if(res.Content.Headers.ContentLength.HasValue && file.Length!=res.Content.Headers.ContentLength.Value)
                                    throw new Exception("媒体文件传输未完成");
                            }
                            if(!File.Exists(dest)) File.Move(part,dest);
                            return "media/"+filename;
                        } finally {if(File.Exists(part)) File.Delete(part);}
                    }
                }
            }
        }
        throw new Exception("多次重定向，文件未下载");
    }
}
}
