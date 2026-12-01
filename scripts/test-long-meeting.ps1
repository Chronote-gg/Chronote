param(
    [ValidateRange(8, 4500)]
    [int] $Seconds = 1800
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$previousEndpoint = $env:TEST_DYNAMODB_ENDPOINT
$previousDuration = $env:SANDBOX_FIXTURE_SECONDS
$container = docker run --detach --rm --publish 127.0.0.1::8000 amazon/dynamodb-local:3.1.0 -jar DynamoDBLocal.jar -inMemory -sharedDb
if ($LASTEXITCODE -ne 0) { throw 'Could not start isolated DynamoDB Local' }

Push-Location -LiteralPath $repo
try {
    $endpoint = docker port $container 8000/tcp | Select-Object -First 1
    if ($LASTEXITCODE -ne 0 -or $endpoint -notmatch '^127\.0\.0\.1:\d+$') {
        throw 'Could not resolve the local DynamoDB port'
    }
    $env:TEST_DYNAMODB_ENDPOINT = "http://$endpoint"
    $env:SANDBOX_FIXTURE_SECONDS = $Seconds
    node node_modules/jest/bin/jest.js --config jest.integration.config.ts --runInBand --runTestsByPath test/scenarios/longMeeting.integration.test.ts
    if ($LASTEXITCODE -ne 0) { throw 'Long meeting fixture failed' }
} finally {
    $env:TEST_DYNAMODB_ENDPOINT = $previousEndpoint
    $env:SANDBOX_FIXTURE_SECONDS = $previousDuration
    Pop-Location
    docker stop $container | Out-Null
}
