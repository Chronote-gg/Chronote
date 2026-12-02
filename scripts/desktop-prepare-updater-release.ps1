$ErrorActionPreference = 'Stop'

if ($env:GITHUB_REF -ne 'refs/heads/master') {
  throw 'Updater releases must be built from master.'
}
$prerelease = $env:PRERELEASE -eq 'true'
$publisherSigning = $env:DESKTOP_SIGNING_ENABLED -eq 'true'
if (-not $prerelease -and -not $publisherSigning) {
  throw 'Stable updater releases require Windows publisher signing.'
}
if ($env:RELEASE_TAG -cnotmatch '^desktop-v(?<version>(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$') {
  throw 'Use a numeric desktop-vX.Y.Z updater release tag.'
}
$version = $Matches.version
if ([version]$version -le [version]'0.1.0') {
  throw 'An updater-enabled installer must upgrade the existing 0.1.0 build.'
}
if ([string]::IsNullOrWhiteSpace($env:DESKTOP_UPDATER_PUBLIC_KEY)) {
  throw 'DESKTOP_UPDATER_PUBLIC_KEY is required.'
}
$endpoint = if ($prerelease) { $env:DESKTOP_BETA_UPDATER_ENDPOINT } else { $env:DESKTOP_UPDATER_ENDPOINT }
$feed = $null
if (-not [uri]::TryCreate($endpoint, [UriKind]::Absolute, [ref]$feed) -or
    $feed.Scheme -ne 'https' -or $feed.IsLoopback -or $feed.UserInfo -or $feed.Fragment) {
  throw 'The selected release channel requires an HTTPS feed without embedded credentials.'
}

if ($env:DESKTOP_BETA_UPDATER_ENDPOINT -and $env:DESKTOP_UPDATER_ENDPOINT -and
    [uri]$env:DESKTOP_BETA_UPDATER_ENDPOINT -eq [uri]$env:DESKTOP_UPDATER_ENDPOINT) {
  throw 'Beta and stable releases must use separate feeds.'
}

$config = @{
  version = $version
  bundle = @{ createUpdaterArtifacts = $true }
  plugins = @{
    updater = @{
      pubkey = $env:DESKTOP_UPDATER_PUBLIC_KEY
      endpoints = @($feed.AbsoluteUri)
      requireSignedVersion = $true
    }
  }
}

if ($publisherSigning) {
  $sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
  $sdkPath = Get-ChildItem -LiteralPath $sdk -Directory |
    Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' -and [version]$_.Name -ge [version]'10.0.26100.0' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64/signtool.exe' } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
  if (-not $sdkPath) { throw 'An x64 Windows SDK SignTool is required.' }

  $package = Join-Path $env:RUNNER_TEMP 'desktop-artifact-signing'
  $archive = "$package.zip"
  Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.artifactsigning.client/1.0.151/microsoft.artifactsigning.client.1.0.151.nupkg' -OutFile $archive
  Expand-Archive -LiteralPath $archive -DestinationPath $package
  $dlib = @(Get-ChildItem -LiteralPath $package -File -Recurse -Filter '*Dlib.dll' |
    Where-Object { $_.Directory.Name -eq 'x64' })
  if ($dlib.Count -ne 1) { throw 'Expected one x64 Artifact Signing Dlib.' }
  $signature = Get-AuthenticodeSignature -LiteralPath $dlib[0].FullName
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
    throw 'Microsoft Artifact Signing Dlib requires a valid Microsoft publisher signature.'
  }

  $metadata = Join-Path $env:RUNNER_TEMP 'desktop-signing-metadata.json'
  @{
    Endpoint = $env:AZURE_ARTIFACT_SIGNING_ENDPOINT
    CodeSigningAccountName = $env:AZURE_ARTIFACT_SIGNING_ACCOUNT_NAME
    CertificateProfileName = $env:AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE_NAME
  } | ConvertTo-Json | Set-Content -LiteralPath $metadata -Encoding utf8NoBOM

  $signer = Join-Path $PSScriptRoot 'desktop-sign-windows.ps1'
  $config.bundle.windows = @{
    signCommand = @{
      cmd = 'pwsh'
      args = @('-NoProfile', '-NonInteractive', '-File', $signer, '%1')
    }
  }
  @(
    "DESKTOP_SIGNTOOL=$sdkPath"
    "DESKTOP_SIGNING_DLIB=$($dlib[0].FullName)"
    "DESKTOP_SIGNING_METADATA=$metadata"
  ) | Add-Content -LiteralPath $env:GITHUB_ENV -Encoding utf8
}

$configPath = Join-Path $env:RUNNER_TEMP 'desktop-updater.json'
$config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $configPath -Encoding utf8NoBOM
@(
  "DESKTOP_ARTIFACT_VERSION=$version"
  "DESKTOP_UPDATER_CONFIG=$configPath"
) | Add-Content -LiteralPath $env:GITHUB_ENV -Encoding utf8
