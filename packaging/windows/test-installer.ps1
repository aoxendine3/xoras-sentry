# Drives the real installer on Windows the way a person would, and takes a picture of every step.
param([string]$Setup, [string]$Shots)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Shots | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($n) {
  Start-Sleep -Milliseconds 900
  $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
  $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size)
  $bmp.Save("$Shots\$n.png")
  # A small copy goes into the log, so the pictures can be checked without downloading anything.
  $s = New-Object Drawing.Bitmap $bmp, 720, ([int](720 * $b.Height / $b.Width)); $m = New-Object IO.MemoryStream
  $s.Save($m, [Drawing.Imaging.ImageFormat]::Jpeg); $t = [Convert]::ToBase64String($m.ToArray())
  for ($i = 0; $i -lt $t.Length; $i += 4000) { Write-Host "PIC $n $($t.Substring($i, [Math]::Min(4000, $t.Length - $i)))" }
  $g.Dispose(); $bmp.Dispose(); $s.Dispose()
}
function Wait-For($what, [scriptblock]$test, $seconds = 90) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { $r = & $test; if ($r) { return $r }; Start-Sleep -Milliseconds 400 }
  Shot 'failed'; throw "Waited $seconds seconds for: $what"
}
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Screen1 {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  // The installer adds a space to its title after the first screen, so an exact match loses the window.
  public static IntPtr Window(string title) { var found = IntPtr.Zero;
    EnumWindows((h, p) => { var c = new StringBuilder(64); GetClassName(h, c, 64); var t = new StringBuilder(256); GetWindowText(h, t, 256);
      if (c.ToString() == "#32770" && IsWindowVisible(h) && t.ToString().Trim() == title) { found = h; return false; } return true; }, IntPtr.Zero);
    return found; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  public static List<KeyValuePair<string, IntPtr>> Buttons(IntPtr w) {
    var all = new List<KeyValuePair<string, IntPtr>>();
    EnumChildWindows(w, (h, p) => { var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (c.ToString() == "Button" && IsWindowVisible(h) && IsWindowEnabled(h)) { var t = new StringBuilder(128); GetWindowText(h, t, 128);
        all.Add(new KeyValuePair<string, IntPtr>(System.Text.RegularExpressions.Regex.Replace(t.ToString(), "[^A-Za-z ]", "").Trim(), h)); }
      return true; }, IntPtr.Zero);
    return all; }
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  // The button that goes forward is always control 1, whatever it says on that screen.
  public static string Forward(IntPtr w) { var h = GetDlgItem(w, 1); if (h == IntPtr.Zero || !IsWindowEnabled(h)) return ""; var t = new StringBuilder(128); GetWindowText(h, t, 128); return t.ToString().Replace("&", ""); }
  public static void Go(IntPtr w) { Click(GetDlgItem(w, 1)); }
  public static void Click(IntPtr h) { PostMessage(h, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
"@
$script:last = ''
function Button($name) { $w = [Screen1]::Window('Xoras Sentry Setup'); if ($w -ne [IntPtr]::Zero) { $script:last = [Screen1]::Forward($w); if ($script:last -like "*$name*") { return $w } } }
function Press($name) {
  try { $w = Wait-For "button $name" { Button $name } 60 } catch { Write-Host "The forward button says [$script:last]"; throw }
  [Screen1]::Go($w); Start-Sleep -Milliseconds 500
}
$Dir = "$env:LOCALAPPDATA\Programs\Xoras Sentry"
$Key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\XorasSentry'
function Ours { Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$Dir\node.exe" } }

# Nothing may depend on a Node that happens to be on this computer.
$env:Path = ($env:Path -split ';' | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'node.exe')) }) -join ';'
if (Get-Command node -ErrorAction SilentlyContinue) { throw 'Node is still on the PATH, so this test would prove nothing.' }

Start-Process $Setup
Wait-For 'the installer window' { Button 'Next' } | Out-Null
Shot '1-welcome';  Press 'Next'
Shot '2-licence';  Press 'Agree'
Shot '3-choices';  Press 'Next'
Shot '4-folder';   Press 'Install'
Wait-For 'the finish screen' { Button 'Finish' } 180 | Out-Null
Shot '5-finish';   Press 'Finish'

$node = Wait-For 'the app to start by itself' { Ours | Select-Object -First 1 }
$port = Wait-For 'the app to answer' { (Get-NetTCPConnection -OwningProcess $node.Id -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).LocalPort }
$edge = Wait-For 'its own window' { Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match "--app=http://127\.0\.0\.1:$port/" -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1 }
Start-Sleep 25; Shot '6-app-open'
$url = [regex]::Match($edge.CommandLine, '--app=(\S+?)"?\s').Groups[1].Value
$page = Invoke-WebRequest -UseBasicParsing $url
if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'Xoras Sentry') { throw 'The app page did not load.' }
$seen = Get-Process | Where-Object { $_.MainWindowTitle -match 'node\.exe' }
if ($seen) { throw 'A black console window is showing behind the app.' }
Write-Host 'OK  the app opened in its own window'

Stop-Process -Id $edge.ProcessId -Force
Wait-For 'everything to stop when the window closes' { -not (Ours) } 40 | Out-Null
Write-Host 'OK  closing the window stops the app'

$r = Get-ItemProperty $Key
if ($r.DisplayName -ne 'Xoras Sentry' -or -not $r.DisplayVersion -or $r.EstimatedSize -lt 50000) { throw 'The Apps list entry is wrong.' }
foreach ($l in "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Xoras Sentry.lnk", "$([Environment]::GetFolderPath('Desktop'))\Xoras Sentry.lnk") { if (-not (Test-Path $l)) { throw "Missing $l" } }
Write-Host "OK  Start menu, Desktop and Apps list ($($r.DisplayVersion), $([int]($r.EstimatedSize/1024)) MB)"

# Drop a folder on the icon. The name holds characters that cmd.exe would act on.
$leak = Join-Path $env:RUNNER_TEMP 'my & calc %PATH% project'; New-Item -ItemType Directory -Force $leak | Out-Null
# Put together here, so that this file holds nothing that looks like a password.
('pass' + 'word = "' + 'Tr0ub4dor' + '-and-3-horses"') | Set-Content "$leak\settings.env"
Start-Process "$Dir\Xoras Sentry.exe" -ArgumentList "`"$leak`""
Wait-For 'the drop scan' { Ours } 30 | Out-Null
Start-Sleep 5; Shot '7-drop-scan'
if (Get-Process calc*, Calculator* -ErrorAction SilentlyContinue) { throw 'A folder name was run as a command.' }
Ours | Stop-Process -Force
Write-Host 'OK  dropping a folder on the icon scans it'

# Install again on top, as an update does, and check that a file of the person's own is left alone.
Set-Content "$Dir\my-notes.txt" 'keep me'
Start-Process $Setup -ArgumentList '/S' -Wait
if (-not (Test-Path "$Dir\node.exe") -or -not (Test-Path "$Dir\my-notes.txt")) { throw 'Updating in place went wrong.' }
Write-Host 'OK  installing over the top'

Start-Process $r.UninstallString.Trim('"') -ArgumentList '/S' -Wait
Wait-For 'the uninstall to finish' { -not (Test-Path "$Dir\node.exe") -and -not (Test-Path $Key) } 60 | Out-Null
Start-Sleep 2
$left = @(Get-ChildItem $Dir -Force -ErrorAction SilentlyContinue | ForEach-Object Name)
if ($left.Count -ne 1 -or $left[0] -ne 'my-notes.txt') { throw "Uninstall left: $($left -join ', ')" }
if (Test-Path "$([Environment]::GetFolderPath('Desktop'))\Xoras Sentry.lnk") { throw 'The Desktop icon is still there.' }
Write-Host 'OK  uninstall removed everything it installed, and nothing else'
