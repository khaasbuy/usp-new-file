<#
  US PRINTINGS ERP - Portable Windows x64 Build Script
  Compatible with Windows PowerShell 5.1 and PowerShell 7+ (pure 7-bit ASCII).
  Requires Windows 10/11 (64-bit) with Node.js 22+ installed on the build PC.

  Outputs:
    ..\US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe
    ..\US_PRINTINGS_ERP_PORTABLE.zip
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Enable TLS 1.2 for Windows PowerShell 5.1 downloads
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
  # Ignore on PowerShell 7+ where modern TLS defaults are active
}

function Write-Utf8NoBom {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Content
  )
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )
  $global:LASTEXITCODE = 0
  & $Command
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE."
  }
}

$DesktopDir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot       = (Resolve-Path (Join-Path $DesktopDir "..")).Path
$StageDir       = Join-Path $DesktopDir "stage"
$RuntimeDir     = Join-Path $StageDir "runtime"
$ServerDir      = Join-Path $StageDir "app-server"
$SeedDbDir      = Join-Path $StageDir "seed-db"
$SnapshotScript = Join-Path $DesktopDir "scripts\snapshot-db.mjs"
$BuildOut       = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE_BUILD"
$PortableOut    = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE"
$PortableZip    = Join-Path $RepoRoot "US_PRINTINGS_ERP_PORTABLE.zip"

$NodeVersion  = "v22.24.0"
$NodeZipName  = "node-$NodeVersion-win-x64.zip"
$NodeZipUrl   = "https://nodejs.org/dist/$NodeVersion/$NodeZipName"
$NodeCacheDir = Join-Path $DesktopDir ".cache"
$NodeZipPath  = Join-Path $NodeCacheDir $NodeZipName
$TempExtract  = Join-Path $NodeCacheDir "extract"
$DownloadTmp  = "$NodeZipPath.downloading"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  US PRINTINGS ERP - Portable Windows x64 Build Pipeline" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

if ($env:OS -ne "Windows_NT") {
  throw "This build script must be run on Windows 10 or Windows 11 (64-bit)."
}
if (-not [Environment]::Is64BitOperatingSystem) {
  throw "64-bit Windows is required to build US_PRINTINGS_ERP.exe."
}
if (-not (Test-Path $SnapshotScript)) {
  throw "Required snapshot helper script not found: $SnapshotScript"
}

try {
  # 1. Verify build-machine Node.js 22+
  $nodeExeCmd = Get-Command node -ErrorAction Stop
  $nodeVerRaw = (& $nodeExeCmd.Source -v 2>&1) | Out-String
  $nodeVer = $nodeVerRaw.Trim()
  Write-Host "[1/7] Build host Node.js: $nodeVer"
  if ($nodeVer -notmatch '^v(\d+)\.') {
    throw "Unable to parse Node.js version string: $nodeVer"
  }
  $nodeMajor = [int]$Matches[1]
  if ($nodeMajor -lt 22) {
    throw "Node.js 22 or newer is required on the build machine. Found $nodeVer."
  }

  # 2. Build fresh frontend (dist/) and backend (server.js)
  Write-Host "[2/7] Building production frontend (dist/) and backend (server.js)..."
  Push-Location $RepoRoot
  try {
    if (-not (Test-Path "node_modules\vite") -or -not (Test-Path "node_modules\esbuild")) {
      Invoke-Checked "npm install (root)" { & npm install }
    }
    Invoke-Checked "npm run build" { & npm run build }
  } finally {
    Pop-Location
  }

  if (-not (Test-Path (Join-Path $RepoRoot "server.js"))) {
    throw "Missing compiled backend after build: server.js"
  }
  if (-not (Test-Path (Join-Path $RepoRoot "dist\index.html"))) {
    throw "Missing production frontend after build: dist\index.html"
  }

  # 3. Prepare clean staging directories
  Write-Host "[3/7] Preparing staging directories..."
  if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $RuntimeDir, $ServerDir, $SeedDbDir, $NodeCacheDir | Out-Null

  # 4. Download and extract bundled Node.js 22 win-x64 portable runtime
  Write-Host "[4/7] Preparing bundled Node.js $NodeVersion win-x64 runtime..."
  if (-not (Test-Path $NodeZipPath)) {
    Write-Host "  Downloading $NodeZipUrl ..."
    if (Test-Path $DownloadTmp) {
      Remove-Item -Path $DownloadTmp -Force
    }
    $prevProgress = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try {
      Invoke-WebRequest -Uri $NodeZipUrl -OutFile $DownloadTmp -UseBasicParsing
    } finally {
      $ProgressPreference = $prevProgress
    }
    Move-Item -Path $DownloadTmp -Destination $NodeZipPath -Force
  } else {
    Write-Host "  Using cached archive: $NodeZipPath"
  }

  if (Test-Path $TempExtract) {
    Remove-Item -Path $TempExtract -Recurse -Force
  }
  try {
    Expand-Archive -Path $NodeZipPath -DestinationPath $TempExtract -Force
  } catch {
    if (Test-Path $NodeZipPath) {
      Remove-Item -Path $NodeZipPath -Force
    }
    throw "Failed to extract $NodeZipName (corrupted cache deleted). Re-run to download again. Details: $($_.Exception.Message)"
  }

  $ExtractedNode = Join-Path $TempExtract "node-$NodeVersion-win-x64\node.exe"
  if (-not (Test-Path $ExtractedNode)) {
    throw "Could not find node.exe inside extracted archive $NodeZipName."
  }
  $BundledNode = Join-Path $RuntimeDir "node.exe"
  Copy-Item -Path $ExtractedNode -Destination $BundledNode -Force
  Remove-Item -Path $TempExtract -Recurse -Force

  $bundledVer = ((& $BundledNode -v 2>&1) | Out-String).Trim()
  Write-Host "  Verified bundled sidecar runtime: $bundledVer"

  # 5. Stage server.js, dist/, minimal production dependencies, and verified seed database snapshot
  Write-Host "[5/7] Staging backend, frontend, dependencies, and seed database..."
  Copy-Item -Path (Join-Path $RepoRoot "server.js") -Destination (Join-Path $ServerDir "server.js") -Force
  Copy-Item -Path (Join-Path $RepoRoot "dist") -Destination (Join-Path $ServerDir "dist") -Recurse -Force

  # Read exact dependency versions from root package.json (dotenv, express, zod)
  $RootPkgJson = Get-Content -Path (Join-Path $RepoRoot "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  $dotenvVer  = if ($RootPkgJson.dependencies.dotenv)  { [string]$RootPkgJson.dependencies.dotenv }  else { "^17.2.3" }
  $expressVer = if ($RootPkgJson.dependencies.express) { [string]$RootPkgJson.dependencies.express } else { "^4.21.2" }
  $zodVer     = if ($RootPkgJson.dependencies.zod)     { [string]$RootPkgJson.dependencies.zod }     else { "^4.6.7" }

  $ServerPkg = [ordered]@{
    name         = "us-printings-erp-server"
    private      = $true
    type         = "module"
    dependencies = [ordered]@{
      dotenv  = $dotenvVer
      express = $expressVer
      zod     = $zodVer
    }
  } | ConvertTo-Json -Depth 4

  Write-Utf8NoBom -Path (Join-Path $ServerDir "package.json") -Content $ServerPkg

  Push-Location $ServerDir
  try {
    Invoke-Checked "npm install (server production deps)" { & npm install --omit=dev --no-audit --no-fund }
  } finally {
    Pop-Location
  }

  # Snapshot existing database.db strictly read-only using the bundled Node.js 22 sidecar.
  # If building from an exported ZIP without a .db file, initialize a fresh clean seed DB
  # inside the staging folder (never touches or overwrites any existing database file).
  $SourceDb = Join-Path $RepoRoot "database.db"
  $FallbackDb = Join-Path $RepoRoot "data\usprintings.sqlite"
  $SeedDbTarget = Join-Path $SeedDbDir "database.db"
  $TempInitDb = $null

  if (Test-Path $SourceDb) {
    Write-Host "  Using existing live database: $SourceDb"
    Invoke-Checked "Verify and snapshot database.db" { & $BundledNode $SnapshotScript $SourceDb $SeedDbTarget }
  } elseif (Test-Path $FallbackDb) {
    Write-Host "  Root database.db not found; using existing database: $FallbackDb"
    Invoke-Checked "Verify and snapshot data/usprintings.sqlite" { & $BundledNode $SnapshotScript $FallbackDb $SeedDbTarget }
  } else {
    Write-Host "  No existing database file found in project folder."
    Write-Host "  Initializing clean schema seed database for first-run Admin Setup..."
    $TempInitDb = Join-Path $StageDir "init-seed-temp.db"
    $prevDbPath = $env:DB_PATH
    $env:DB_PATH = $TempInitDb
    Push-Location $RepoRoot
    try {
      Invoke-Checked "Initialize clean seed database (scripts/init-db.ts)" { & npx --no-install tsx scripts/init-db.ts }
    } finally {
      Pop-Location
      if ($null -eq $prevDbPath) {
        Remove-Item Env:DB_PATH -ErrorAction SilentlyContinue
      } else {
        $env:DB_PATH = $prevDbPath
      }
    }
    Invoke-Checked "Verify and snapshot clean seed database" { & $BundledNode $SnapshotScript $TempInitDb $SeedDbTarget }
    foreach ($suffix in @("", "-wal", "-shm")) {
      $tmpFile = "$TempInitDb$suffix"
      if (Test-Path $tmpFile) {
        Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
      }
    }
  }

  # 6. Install Electron and package Windows x64 portable directory
  Write-Host "[6/7] Installing Electron dependencies and packaging US_PRINTINGS_ERP.exe..."
  Push-Location $DesktopDir
  try {
    if (-not (Test-Path "node_modules")) {
      Invoke-Checked "npm install (desktop Electron)" { & npm install --no-audit --no-fund }
    }
    Invoke-Checked "electron-builder win-x64 dir" { & npm run dist:win-dir }
  } finally {
    Pop-Location
  }

  # 7. Assemble final portable folder and ZIP archive
  Write-Host "[7/7] Creating US_PRINTINGS_ERP_PORTABLE and US_PRINTINGS_ERP_PORTABLE.zip..."
  $UnpackedDir = Join-Path $BuildOut "win-unpacked"
  $BuiltExe    = Join-Path $UnpackedDir "US_PRINTINGS_ERP.exe"
  if (-not (Test-Path $BuiltExe)) {
    throw "Expected executable missing after packaging: $BuiltExe"
  }

  if (Test-Path $PortableOut) {
    Remove-Item -Path $PortableOut -Recurse -Force
  }
  if (Test-Path $PortableZip) {
    Remove-Item -Path $PortableZip -Force
  }

  Copy-Item -Path $UnpackedDir -Destination $PortableOut -Recurse -Force
  Copy-Item -Path (Join-Path $DesktopDir "README.txt") -Destination (Join-Path $PortableOut "README.txt") -Force

  $ZipItems = Get-ChildItem -Path $PortableOut -Force | Select-Object -ExpandProperty FullName
  Compress-Archive -Path $ZipItems -DestinationPath $PortableZip -CompressionLevel Optimal -Force

  Write-Host ""
  Write-Host "BUILD COMPLETE!" -ForegroundColor Green
  Write-Host "  Portable folder : $PortableOut"
  Write-Host "  Executable      : $(Join-Path $PortableOut 'US_PRINTINGS_ERP.exe')"
  Write-Host "  Portable ZIP    : $PortableZip"
  Write-Host ""
  Write-Host "IMPORTANT: Test US_PRINTINGS_ERP.exe on a clean Windows 10/11 PC without Node.js installed." -ForegroundColor Yellow
} finally {
  # Clean temporary extraction and staging folders safely (never touches database.db or final outputs)
  if (Test-Path $TempExtract) {
    Remove-Item -Path $TempExtract -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $DownloadTmp) {
    Remove-Item -Path $DownloadTmp -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $BuildOut) {
    Remove-Item -Path $BuildOut -Recurse -Force -ErrorAction SilentlyContinue
  }
}
