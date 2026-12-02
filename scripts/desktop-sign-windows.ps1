param(
  [Parameter(Mandatory)]
  [string] $FilePath
)

$ErrorActionPreference = 'Stop'
& $env:DESKTOP_SIGNTOOL sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib $env:DESKTOP_SIGNING_DLIB /dmdf $env:DESKTOP_SIGNING_METADATA $FilePath
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$signature = Get-AuthenticodeSignature -LiteralPath $FilePath
if ($signature.Status -ne 'Valid' -or $null -eq $signature.TimeStamperCertificate) {
  throw "Missing valid timestamped Windows signature on $FilePath."
}
