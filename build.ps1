param([switch]$Test)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$version='1.0.4370.26'
$hash='1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
New-Item -ItemType Directory -Path build -Force | Out-Null
if (!(Test-Path -LiteralPath 'build/WebView2.zip')) {
    Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile 'build/WebView2.zip'
}
if ((Get-FileHash -LiteralPath 'build/WebView2.zip').Hash -ne $hash) { throw "WebView2 package SHA-256 mismatch" }
tar.exe -xf build/WebView2.zip -C build lib/net462 runtimes/win-x64/native/WebView2Loader.dll LICENSE.txt NOTICE.txt
if ($LASTEXITCODE -ne 0) {throw 'Cannot extract WebView2'}
$compiler=Get-ChildItem -Path 'C:\Program Files\Microsoft Visual Studio\*\*\MSBuild\Current\Bin\Roslyn\csc.exe' | Sort-Object FullName -Descending | Select-Object -First 1
if (!$compiler) {throw 'Install Visual Studio Build Tools (Roslyn csc.exe) first.'}
$flags=@('/nologo','/optimize+','/codepage:65001','/langversion:latest','/platform:x64','/r:System.Net.Http.dll','/r:System.Web.Extensions.dll','/win32icon:src/app.ico')
foreach ($dll in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll') {
    $flags+="/r:build/lib/net462/$dll"
    $flags+="/resource:build/lib/net462/$dll,$dll"
}
foreach ($file in 'LICENSE.txt','NOTICE.txt','runtimes/win-x64/native/WebView2Loader.dll') {
    $flags+="/resource:build/$file,$([IO.Path]::GetFileName($file))"
}
foreach ($file in 'app.html','reader.html','parser.js','collect.js') {$flags+="/resource:src/$file,$file"}
if($Test) {
    $flags+='/define:TEST','/target:exe','/out:build/test.exe','/resource:tests/tests.js,tests.js','tests/TestHost.cs'
} else {
    $flags+='/target:winexe',('/out:'+[char]0x5e16+[char]0x85cf+'.exe')
}
& $compiler.FullName @flags 'src/Main.cs' 'src/Browser.cs' 'src/Media.cs'
if($LASTEXITCODE -ne 0) {throw 'Compilation failed'}
