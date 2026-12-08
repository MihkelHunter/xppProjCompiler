<#
.SYNOPSIS
  Import an xppc project (.xpo) into an AX 2012 AOS and compile it headlessly, printing the compiler output.

.DESCRIPTION
  Runs Ax32.exe with an autorun script: XpoImport, then the helper class (ax-runner\, XppcCompileRunner)
  compiles each element and writes its compiler output to a file that this script prints as
  "\path(line,col): error|warning: message". Exit code: 0 clean, 1 compile errors, 2 helper did not run.

  Settings (parameters override environment variables):
    -Config  / XPPC_AX_CONFIG   .axc client config of the AOS to use. Point it at a DEV environment.
    -Runner  / XPPC_AX_RUNNER   helper class name in the AOT (default XppcCompileRunner). If you imported
                                the helper under your own name/prefix, set this to that name.
    -LogDir  / XPPC_AX_LOGDIR   import log folder (default %USERPROFILE%\.xppc\ax-import-log)
    -Ax32    / XPPC_AX32        Ax32.exe path (default: standard AX 2012 client location)

  Every run is logged: a row in <LogDir>\imports.csv, and a folder <LogDir>\runs\<time>_<name>\
  holding the exact .xpo imported, autorun.xml, autorun.log, elements.txt and result.txt.

.EXAMPLE
  ax-compile -ProjectDir . -Note "fix rounding in invoice posting"   # xppc build, import, compile
  ax-compile -Xpo foo.xpo -Elements '\Classes\Foo'                    # import a given .xpo, compile given AOT paths
  ax-compile -NoImport -Elements '\Classes\Foo'                       # compile what is in the AOT already
  ax-compile -ProjectDir <xppc folder>\ax-runner                      # first time: install the helper class
                                                                      # (skip if already installed under another name)
#>
param(
    [string]   $ProjectDir,
    [string]   $Xpo,
    [string[]] $Elements   = @(),
    [switch]   $NoImport,
    [string]   $Note       = '',
    [string]   $Config,
    [string]   $Runner,
    [string]   $LogDir,
    [string]   $Ax32,
    [int]      $TimeoutSec = 900,
    [switch]   $Raw
)
$ErrorActionPreference = 'Stop'

# Settings: parameter, else environment variable (also the saved user value, which processes
# started before it was set don't see), else default
function Get-Setting([string]$value, [string]$name, [string]$default) {
    if ($value) { return $value }
    $v = [Environment]::GetEnvironmentVariable($name)
    if (-not $v) { $v = [Environment]::GetEnvironmentVariable($name, 'User') }
    if ($v) { return $v }
    return $default
}
$Config = Get-Setting $Config 'XPPC_AX_CONFIG' ''
$Runner = Get-Setting $Runner 'XPPC_AX_RUNNER' 'XppcCompileRunner'
$LogDir = Get-Setting $LogDir 'XPPC_AX_LOGDIR' (Join-Path $env:USERPROFILE '.xppc\ax-import-log')
$Ax32   = Get-Setting $Ax32   'XPPC_AX32'      'C:\Program Files (x86)\Microsoft Dynamics AX\60\Client\Bin\Ax32.exe'

if (-not $Config) { throw "No AX client config: pass -Config <file.axc> or set XPPC_AX_CONFIG (use a DEV environment)" }
if (-not (Test-Path $Config)) { throw "AX client config not found: $Config" }
if (-not (Test-Path $Ax32)) { throw "Ax32.exe not found: $Ax32 (set XPPC_AX32)" }
if (-not $ProjectDir -and -not $Xpo -and -not $Elements -and (Test-Path 'xppproj.json')) { $ProjectDir = '.' }

$aotRoots = @{
    Classes = '\Classes'; Jobs = '\Jobs'; Forms = '\Forms'; Queries = '\Queries'; Macros = '\Macros'
    Tables = '\Data Dictionary\Tables'; Maps = '\Data Dictionary\Maps'; Views = '\Data Dictionary\Views'
    ExtendedDataTypes = '\Data Dictionary\Extended Data Types'; BaseEnums = '\Data Dictionary\Base Enums'
    SSRSReports = '\SSRS Reports\Reports'
}

$proj = $null
if ($ProjectDir) {
    $ProjectDir = (Resolve-Path $ProjectDir).Path
    & xppc build $ProjectDir
    if ($LASTEXITCODE) { throw "xppc build failed" }
    $proj = Get-Content (Join-Path $ProjectDir 'xppproj.json') -Raw | ConvertFrom-Json
    if (-not $Xpo) { $Xpo = Join-Path $ProjectDir $proj.output }
    if (-not $Elements) {
        $Elements = foreach ($typeDir in Get-ChildItem (Join-Path $ProjectDir 'src') -Directory) {
            $root = $aotRoots[$typeDir.Name]
            if (-not $root) { Write-Warning "Not compiling $($typeDir.Name) elements (no AOT path mapping)"; continue }
            foreach ($el in Get-ChildItem $typeDir.FullName -Directory) { "$root\$($el.Name)" }
        }
    }
}
if (-not $NoImport -and -not $Xpo) { throw "Give -ProjectDir or -Xpo (or run in an xppc project folder), or use -NoImport -Elements" }
if ($NoImport -and -not $Elements) { throw "Nothing to compile: give -Elements, or -ProjectDir / run in an xppc project folder" }
if ($Xpo) { $Xpo = (Resolve-Path $Xpo).Path }

$startTime = Get-Date
$runName = if ($proj) { $proj.name } elseif ($Xpo) { [IO.Path]::GetFileNameWithoutExtension($Xpo) } else { 'compile-only' }
$jobDir = Join-Path $LogDir ("runs\" + $startTime.ToString('yyyyMMdd-HHmmss') + "_$runName")
New-Item -ItemType Directory -Force $jobDir | Out-Null
$xpoHash = ''
$sourceXpo = ''
if (-not $NoImport) {
    # import the archived copy, so the log holds exactly what went into AX
    $archived = Join-Path $jobDir ([IO.Path]::GetFileName($Xpo))
    Copy-Item $Xpo $archived
    $xpoHash = (Get-FileHash $archived -Algorithm SHA256).Hash.Substring(0, 16)
    $sourceXpo = $Xpo
    $Xpo = $archived
}

function Add-ImportLogEntry([string]$status, [int]$errorCount = 0, [int]$warningCount = 0) {
    $axLog = if (Test-Path "$jobDir\autorun.log") { Get-Content "$jobDir\autorun.log" } else { @() }
    $imported = $axLog | Where-Object { $_ -match 'Imported AOT element: (.+?)</Info>' } | ForEach-Object { $Matches[1] }
    $aosLine = Get-Content $Config -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\s*aos2,Text,' } | Select-Object -First 1
    [pscustomobject]@{
        Time             = $startTime.ToString('yyyy-MM-dd HH:mm:ss')
        By               = if ($env:CLAUDECODE) { "Claude ($env:USERNAME)" } else { $env:USERNAME }
        Machine          = $env:COMPUTERNAME
        Aos              = "$aosLine" -replace '^\s*aos2,Text,', ''
        Action           = if ($NoImport) { 'compile' } else { 'import+compile' }
        Project          = $runName
        SourceXpo        = $sourceXpo
        XpoSha256        = $xpoHash
        ImportedElements = ($imported -join '; ')
        Compiled         = ($Elements -join '; ')
        Status           = $status
        Errors           = $errorCount
        Warnings         = $warningCount
        Note             = $Note
        RunFolder        = $jobDir
    } | Export-Csv (Join-Path $LogDir 'imports.csv') -Append -NoTypeInformation -Encoding UTF8
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText("$jobDir\elements.txt", (($Elements | ForEach-Object { "$_`r`n" }) -join ''), $utf8)

$esc = [Security.SecurityElement]
$import = if ($NoImport) { '' } else { "  <XpoImport file=`"$($esc::Escape($Xpo))`" />`r`n" }
$xml = @"
<?xml version="1.0" encoding="utf-8"?>
<AxaptaAutoRun exitWhenDone="true" logFile="$($esc::Escape("$jobDir\autorun.log"))">
$import  <Run type="class" name="$($esc::Escape($Runner))" method="main" />
</AxaptaAutoRun>
"@
[IO.File]::WriteAllText("$jobDir\autorun.xml", $xml, $utf8)

$env:XPPC_AX_JOBDIR = "$jobDir\"
$env:CLAUDE_AX_JOBDIR = "$jobDir\"   # read by helper versions installed before the rename
$axArgs = @("`"$Config`"", '-development', '-internal=noModalBoxes', '-lazyclassloading', '-lazytableloading',
            "`"-StartupCmd=autorun_$jobDir\autorun.xml`"")
Write-Host "Run folder: $jobDir"
Write-Host "Starting Ax32 ($($Elements.Count) elements, timeout ${TimeoutSec}s)..."
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath $Ax32 -ArgumentList $axArgs -PassThru

while (-not $p.HasExited -and -not (Test-Path "$jobDir\done.txt") -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
    Start-Sleep -Seconds 2
}
if (-not $p.HasExited) {
    if (Test-Path "$jobDir\done.txt") { if (-not $p.WaitForExit(60000)) { $p.Kill() } }
    else { Write-Warning "Timed out after ${TimeoutSec}s; killing Ax32 (a dialog probably blocked it)"; $p.Kill() }
}
Write-Host ("Ax32 finished in {0:n0}s" -f $sw.Elapsed.TotalSeconds)

if ($Raw -and (Test-Path "$jobDir\autorun.log")) { Write-Host "--- autorun.log"; Get-Content "$jobDir\autorun.log" }
elseif (Test-Path "$jobDir\autorun.log") {
    # import result lines and any autorun/infolog errors
    Get-Content "$jobDir\autorun.log" | Where-Object { $_ -match '<Error>|Imported AOT element|\d+ (errors|warnings)' } |
        ForEach-Object { $_ -replace '</?(Info|Error)>', '' }
}
if (-not (Test-Path "$jobDir\result.txt")) {
    Add-ImportLogEntry 'helper did not run'
    Write-Error "No result.txt: $Runner did not run (not in the AOT, does not compile, or the import blocked). See $jobDir"
    exit 2
}
$lines = Get-Content "$jobDir\result.txt" -Encoding UTF8
if ($Raw) { Write-Host "--- result.txt"; $lines }
$severityNames = @{ '0' = 'error'; '1' = 'warning' }
$errors = 0; $warnings = 0; $finished = $false
Write-Host "--- compiler output"
foreach ($line in $lines) {
    $f = $line -split "`t"
    switch ($f[0]) {
        'MSG' {
            $sev = if ($f[1] -match '\((\d+)\)$') { $Matches[1] } else { '?' }
            $name = if ($severityNames[$sev]) { $severityNames[$sev] } else { "severity $sev" }
            if ($sev -eq '0') { $errors++ } elseif ($sev -eq '1') { $warnings++ }
            "{0}({1},{2}): {3}: {4} [code {5}]" -f $f[2], $f[3], $f[4], $name, $f[5], $f[6]
        }
        'ELEMENT' { if ($f[2] -eq 'NOTFOUND') { "$($f[1]): NOT FOUND in AOT"; $errors++ } }
        'INFOLOG' { "infolog: $($f[1])" }
        'FATAL'   { "FATAL: $($f[1])"; $errors++ }
        'END'     { $finished = $true }
    }
}
if (-not $finished) { Write-Warning "result.txt has no END line; the run did not complete"; $errors++ }
Add-ImportLogEntry $(if (-not $finished) { 'incomplete' } elseif ($errors) { 'compile errors' } else { 'ok' }) $errors $warnings
Write-Host ("{0} elements, {1} errors, {2} warnings  (log: {3})" -f $Elements.Count, $errors, $warnings, $jobDir)
exit ([int]($errors -gt 0))
