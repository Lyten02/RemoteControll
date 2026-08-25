$ErrorActionPreference = "Stop"

$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

Import-Module CredentialManager

$credential = Get-StoredCredential `
    -Target "omp-telegram-control/telegram-bot-token"

if ($null -eq $credential) {
    throw "Telegram token отсутствует в Windows Credential Manager"
}

$env:TELEGRAM_BOT_TOKEN = $credential.GetNetworkCredential().Password
$projectRoot = Split-Path -Parent $PSScriptRoot
$exitCode = 0
$restartDelaySeconds = 1
try {
    Push-Location $projectRoot
    try {
        while ($true) {
            $startedAt = [DateTimeOffset]::UtcNow
            corepack pnpm run start:app
            $childExitCode = $LASTEXITCODE
            $runtimeSeconds = ([DateTimeOffset]::UtcNow - $startedAt).TotalSeconds

            if ($childExitCode -eq 0) {
                $exitCode = 0
                break
            }
            if ($childExitCode -eq 75) {
                Write-Host "Hot reload requested; restarting daemon."
                $restartDelaySeconds = 1
                continue
            }

            if ($runtimeSeconds -ge 60) {
                $restartDelaySeconds = 1
            }
            Write-Warning "Daemon exited with code $childExitCode; restarting in $restartDelaySeconds second(s)."
            Start-Sleep -Seconds $restartDelaySeconds
            $restartDelaySeconds = [Math]::Min($restartDelaySeconds * 2, 60)
        }
    }
    finally {
        Pop-Location
    }
}
finally {
    Remove-Item Env:TELEGRAM_BOT_TOKEN -ErrorAction SilentlyContinue
}

exit $exitCode
