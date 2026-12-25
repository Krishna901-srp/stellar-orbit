# Installs the Warden desktop app on Windows, from the latest GitHub release.
# In PowerShell:
#
#   irm https://raw.githubusercontent.com/Krishna901-srp/stellar-orbit/main/install.ps1 | iex
#
# Downloads the installer, checks it against the release's SHA-256 checksum,
# and runs it. Warden installs for your user only (no administrator needed),
# then opens with its setup screen. WARDEN_REPO (owner/name) picks another repository.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # makes downloads much faster in Windows PowerShell
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $repo = if ($env:WARDEN_REPO) { $env:WARDEN_REPO } else { 'Krishna901-srp/stellar-orbit' }

  try {
    Write-Host 'Finding the latest Warden release...'
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers @{ Accept = 'application/vnd.github+json' }
    $asset = $release.assets | Where-Object { $_.name -like 'Warden-*-windows-x64-setup.exe' } | Select-Object -First 1
    if (-not $asset) { throw 'the latest release has no Windows installer.' }
    $sum = $release.assets | Where-Object { $_.name -eq "$($asset.name).sha256" } | Select-Object -First 1
    if (-not $sum) { throw "the release has no checksum for $($asset.name), so the download can't be checked." }

    $file = Join-Path $env:TEMP $asset.name
    Write-Host "Downloading Warden $($release.tag_name) ($($asset.name), about 110 MB)..."
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $file -UseBasicParsing
    Invoke-WebRequest -Uri $sum.browser_download_url -OutFile "$file.sha256" -UseBasicParsing
    $want = ((Get-Content -Raw "$file.sha256").Trim() -split '\s+')[0].ToLowerInvariant()
    $got = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLowerInvariant()
    if ($want -ne $got) {
      Remove-Item $file, "$file.sha256" -ErrorAction SilentlyContinue
      throw "the download is damaged (its checksum doesn't match). Run the command again."
    }
    Write-Host 'Checksum OK. Installing...'
    Start-Process -FilePath $file -Wait
    Remove-Item $file, "$file.sha256" -ErrorAction SilentlyContinue
    Write-Host ''
    Write-Host 'Warden is installed and opens with a setup screen (about 2 minutes). Later, find it in the Start menu.'
    Write-Host 'Stellar testnet only: test money only.'
  } catch {
    Write-Host "Warden install stopped: $($_.Exception.Message)" -ForegroundColor Red
  }
}
