$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/mostafaYasserDev/almoaledrashdan_bot.git"
$TargetDir = Join-Path $env:USERPROFILE "almoaledrashdan_bot"

Write-Host "جاري تجهيز بيئة بوت تليجرام الشخصي (OpenCode) على ويندوز..." -ForegroundColor Cyan

# Ensure we are inside the repo or clone it
if (-not (Test-Path "package.json") -or -not ((Get-Content "package.json" -Raw) -match "opencode-telegram")) {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Git غير مثبت — جاري محاولة التثبيت عبر winget..." -ForegroundColor Yellow
    winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
  }
  if (Test-Path (Join-Path $TargetDir ".git")) {
    Write-Host "تحديث المستودع في $TargetDir..." -ForegroundColor Cyan
    git -C $TargetDir pull --ff-only
  } else {
    Write-Host "جاري تنزيل المستودع إلى $TargetDir..." -ForegroundColor Cyan
    git clone $RepoUrl $TargetDir
  }
  Set-Location $TargetDir
}

$env:Path = "$env:USERPROFILE\.bun\bin;$env:USERPROFILE\.opencode\bin;$env:Path"

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Write-Host "Bun غير مثبت — جاري تثبيته تلقائياً..." -ForegroundColor Yellow
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"
  $env:Path = "$env:USERPROFILE\.bun\bin;$env:Path"
}

if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
  Write-Host "OpenCode غير مثبت — جاري تثبيته تلقائياً..." -ForegroundColor Yellow
  try {
    bun install -g opencode-ai
  } catch {
    Write-Host "تعذر تثبيت OpenCode تلقائياً، يمكنك تثبيته لاحقاً من opencode.ai" -ForegroundColor Yellow
  }
}

Write-Host "جاري تثبيت المكتبات..." -ForegroundColor Cyan
bun install

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Host "جاري محاولة تثبيت ffmpeg لريكوردات تليجرام..." -ForegroundColor Yellow
  try { winget install --id Gyan.FFmpeg -e --source winget --accept-package-agreements --accept-source-agreements } catch {}
}

$port = if ($env:SETUP_PORT) { $env:SETUP_PORT } else { "4321" }
Start-Process "http://127.0.0.1:$port"

bun run src/setup.ts
