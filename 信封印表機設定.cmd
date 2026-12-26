@echo off
chcp 65001 >nul
set "MK_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex (([IO.File]::ReadAllText($env:MK_SELF,[Text.Encoding]::UTF8) -split '(?m)^#PS#\s*$',2)[1])"
pause
exit /b
#PS#
# 在這台電腦加一台「信封專用」的印表機：L6580 信封（同一台機器，只是預設固定成 後方進紙槽＋普通紙＋單面＋信封尺寸）。
# 種類送「普通紙」是因為印表機自己記的就是「進紙槽＝DL、普通紙」，兩邊要一樣才會印，不一樣會跳「紙張不符」。
# 原本的 L6580 完全不動。換了信封尺寸，再執行一次、打新的寬高。不要了，到「印表機與掃描器」移除這一台就好。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Printing, ReachFramework
$kinds = [ordered]@{ '信封' = 'L6580 信封' }
function Set-Envelope($name, $w, $h) {
  $a = [Math]::Min($w, $h); $b = [Math]::Max($w, $h)
  if ($a -lt 6.4 -or $a -gt 21.59 -or $b -lt 12.7 -or $b -gt 60) { throw "$w x $h 公分這台印表機放不進去（短邊 6.4～21.5，長邊 12.7 以上）" }
  $pw = [int][Math]::Round($a * 10000); $ph = [int][Math]::Round($b * 10000)
  $src = Get-Printer | Where-Object { $_.DriverName -eq 'EPSON L6580 Series' -and $_.Name -notlike 'L6580*信封' } | Select-Object -First 1
  if (-not $src) { throw '這台電腦找不到 L6580。請先裝好 L6580 印表機，再執行一次。' }
  $has = @(Get-Printer | ForEach-Object Name)
  if ($has -contains 'L6580 小信封' -and $has -notcontains $name) { Rename-Printer -Name 'L6580 小信封' -NewName $name } # 以前分大小兩台
  if (-not (Get-Printer | Where-Object { $_.Name -eq $name })) { Add-Printer -Name $name -DriverName $src.DriverName -PortName $src.PortName -Comment '信封專用：後方進紙槽、普通紙、單面' }
  elseif ((Get-Printer -Name $name).PortName -ne $src.PortName) { Set-Printer -Name $name -PortName $src.PortName } # L6580 重裝過、換了位置
  $xml = '<?xml version="1.0" encoding="UTF-8"?><psf:PrintTicket xmlns:psf="http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" version="1" xmlns:ns0000="http://schema.epson.net/printschema/business/v100" xmlns:psk="http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords">' +
    '<psf:Feature name="psk:PageInputBin"><psf:Option name="ns0000:AutoSheetFeeder"/></psf:Feature><psf:Feature name="psk:PageMediaType"><psf:Option name="psk:Plain"/></psf:Feature><psf:Feature name="psk:JobDuplexAllDocumentsContiguously"><psf:Option name="psk:OneSided"/></psf:Feature>' +
    '<psf:Feature name="psk:PageMediaSize"><psf:Option name="psk:CustomMediaSize"><psf:ScoredProperty name="psk:MediaSizeWidth"><psf:ParameterRef name="psk:PageMediaSizeMediaSizeWidth"/></psf:ScoredProperty><psf:ScoredProperty name="psk:MediaSizeHeight"><psf:ParameterRef name="psk:PageMediaSizeMediaSizeHeight"/></psf:ScoredProperty></psf:Option></psf:Feature>' +
    "<psf:ParameterInit name=`"psk:PageMediaSizeMediaSizeWidth`"><psf:Value xsi:type=`"xsd:integer`">$pw</psf:Value></psf:ParameterInit><psf:ParameterInit name=`"psk:PageMediaSizeMediaSizeHeight`"><psf:Value xsi:type=`"xsd:integer`">$ph</psf:Value></psf:ParameterInit></psf:PrintTicket>"
  $std = @{ '110000x220000' = 'psk:ISODLEnvelope'; '105000x241000' = 'psk:NorthAmericaNumber10Envelope'; '114000x162000' = 'psk:ISOC6Envelope' }["${pw}x$ph"]
  if ($std) { $xml = $xml -replace '<psf:Feature name="psk:PageMediaSize">.*(?=</psf:PrintTicket>)', "<psf:Feature name=`"psk:PageMediaSize`"><psf:Option name=`"$std`"><psf:ScoredProperty name=`"psk:MediaSizeWidth`"><psf:Value xsi:type=`"xsd:integer`">$pw</psf:Value></psf:ScoredProperty><psf:ScoredProperty name=`"psk:MediaSizeHeight`"><psf:Value xsi:type=`"xsd:integer`">$ph</psf:Value></psf:ScoredProperty></psf:Option></psf:Feature>" }
  $q = New-Object System.Printing.PrintQueue((New-Object System.Printing.LocalPrintServer), $name, [System.Printing.PrintSystemDesiredAccess]::AdministratePrinter)
  $delta = New-Object System.Printing.PrintTicket((New-Object IO.MemoryStream(, [Text.Encoding]::UTF8.GetBytes($xml))))
  $r = $q.MergeAndValidatePrintTicket($q.DefaultPrintTicket, $delta)
  $q.DefaultPrintTicket = $r.ValidatedPrintTicket; $q.UserPrintTicket = $r.ValidatedPrintTicket; $q.Commit(); $q.Dispose()
  # 重新讀一次，確定真的設進去
  $t = [xml](New-Object IO.StreamReader((New-Object System.Printing.LocalPrintServer).GetPrintQueue($name).UserPrintTicket.GetXmlStream())).ReadToEnd()
  function Opt($f) { ($t.PrintTicket.Feature | Where-Object { $_.name -eq $f }).Option.name }
  function Par($f) { [int]($t.PrintTicket.ParameterInit | Where-Object { $_.name -eq $f }).Value.InnerText }
  if ((Opt 'psk:PageInputBin') -ne 'ns0000:AutoSheetFeeder' -or (Opt 'psk:PageMediaType') -ne 'psk:Plain' -or $(if ($std) { (Opt 'psk:PageMediaSize') -ne $std } else { [Math]::Abs((Par 'psk:PageMediaSizeMediaSizeWidth') - $pw) -gt 200 -or [Math]::Abs((Par 'psk:PageMediaSizeMediaSizeHeight') - $ph) -gt 200 })) { throw "$name 沒有設成功，請拍這個畫面傳給負責的人" }
  Write-Host "✓ $name 設好了：$w x $h 公分、後方進紙槽、單面" -ForegroundColor Green
}
Write-Host "信封印表機設定（L6580）`n"
# MK_ENV_SIZE：小幫手「列印設定」下載的檔案會帶尺寸進來（例如 22.5x11.5），就不用再打一次
if (-not $env:MK_ENV_SIZE) { Write-Host "把信封橫的擺，量左右叫「寬」、上下叫「高」，單位公分（我們的信封是 DL：寬 22、高 11）。`n" }
foreach ($k in $kinds.Keys) {
  $in = @{}
  foreach ($d in '寬', '高') { $v = if ($env:MK_ENV_SIZE) { ($env:MK_ENV_SIZE -split ';')[@($kinds.Keys).IndexOf($k)] -split 'x' | Select-Object -Index (@('寬', '高').IndexOf($d)) } else { Read-Host "$k 的$d（公分）" }; if (-not "$v".Trim()) { break }; $n = 0.0; if (-not [double]::TryParse("$v".Trim(), [ref]$n)) { Write-Host '只能打數字，這個先跳過' -ForegroundColor Red; break }; $in[$d] = $n }
  if ($in.Count -eq 2) { try { Set-Envelope $kinds[$k] $in['寬'] $in['高'] } catch { Write-Host "✗ ${k}：$($_.Exception.Message)" -ForegroundColor Red } } else { Write-Host "  $k 跳過" }
}
Write-Host "`n接下來：小幫手 → 月結文件 → 列印設定，尺寸要一樣，按「試印 1 個」，印表機選上面設好的那一台。"
