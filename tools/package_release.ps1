param(
    [Parameter(Mandatory = $true)]
    [string]$Phase,
    [Parameter(Mandatory = $true)]
    [string]$Build,
    [string]$OutDir = "C:\Users\user\Downloads\cutwright"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$zipPath = Join-Path $OutDir "CutwrightStudio_phase${Phase}_build${Build}.zip"

if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}
if (Test-Path $zipPath) {
    Remove-Item $zipPath -Force
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# Only package git-tracked files so node_modules/, venvs/, models/, renders/, exports/, keys.env are never included.
$files = git -C $repoRoot ls-files
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    $count = 0
    foreach ($rel in $files) {
        $full = Join-Path $repoRoot ($rel -replace '/', '\')
        if (Test-Path $full -PathType Leaf) {
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $full, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
            $count++
        }
    }
} finally {
    $zip.Dispose()
}

$mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
Write-Output "Created $zipPath ($count files, $mb MB)"
