# Points the deployed Worker at a (new) Telegram bot:
#   1. asks for the BotFather token (hidden input) and checks it with Telegram
#   2. uploads BOT_TOKEN and a fresh random WEBHOOK_SECRET as Worker secrets
#   3. registers the webhook on the main domain and shows Telegram's webhook status
# No redeploy needed: the admin page reads the bot's username from Telegram.
#
# Usage (from worker/):  pnpm bot:connect
#                        pnpm bot:connect -- -Domain other.example.com
param([string]$Domain = 'ailanbot.likecactus.com')

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Get-Plain([Security.SecureString]$s) {
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

$token = (Get-Plain (Read-Host 'BOT_TOKEN tu @BotFather (khong hien khi go)' -AsSecureString)).Trim()
if ($token -notmatch '^\d{6,}:[A-Za-z0-9_-]{30,}$') { throw 'Token khong dung dang 123456789:AA... - copy lai tu BotFather.' }

$api = "https://api.telegram.org/bot$token"
try { $me = Invoke-RestMethod "$api/getMe" } catch { throw 'Telegram tu choi token nay.' }
Write-Host "Bot: @$($me.result.username) ($($me.result.first_name))" -ForegroundColor Green

# 30 random bytes -> 40 URL-safe chars (Telegram allows A-Z a-z 0-9 _ -)
$bytes = New-Object byte[] 30
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secret = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_')

# `secret bulk` from a temp JSON file avoids stdin newline issues; the file is deleted right after.
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("ailan-secrets-" + [Guid]::NewGuid() + '.json')
try {
    [IO.File]::WriteAllText($tmp, (@{ BOT_TOKEN = $token; WEBHOOK_SECRET = $secret } | ConvertTo-Json -Compress))
    pnpm wrangler secret bulk $tmp
    if ($LASTEXITCODE -ne 0) { throw 'Khong dat duoc secret (da dang nhap wrangler chua? pnpm wrangler login)' }
} finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }

# New secrets take a moment to reach the Worker; register the webhook after that.
Start-Sleep -Seconds 5
$r = Invoke-RestMethod "$api/setWebhook" -Method Post -Body @{
    url                  = "https://$Domain/tg/$secret"
    secret_token         = $secret
    drop_pending_updates = 'true'
    allowed_updates      = '["message","callback_query"]'
}
if (-not $r.ok) { throw "setWebhook loi: $($r.description)" }

$info = (Invoke-RestMethod "$api/getWebhookInfo").result
Write-Host "Webhook: https://$Domain/tg/****  (dang cho: $($info.pending_update_count))" -ForegroundColor Green
Write-Host "Xong. Nhan thu cho https://t.me/$($me.result.username)"
