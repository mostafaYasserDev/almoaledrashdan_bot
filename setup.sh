#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/mostafaYasserDev/almoaledrashdan_bot.git"
TARGET_DIR="${HOME}/almoaledrashdan_bot"

echo "🤖 جاري تجهيز بيئة بوت تليجرام الشخصي (OpenCode)..."

export PATH="$HOME/.bun/bin:$HOME/.opencode/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH"

# If executed standalone (e.g. curl | bash), clone the repository first
if [ ! -f "package.json" ] || ! grep -q '"opencode-telegram"' package.json 2>/dev/null; then
  if ! command -v git >/dev/null 2>&1; then
    echo "📦 Git غير مثبت — يرجى تثبيت Git أولاً ثم إعادة المحاولة."
    exit 1
  fi
  if [ -d "$TARGET_DIR/.git" ]; then
    echo "🔄 تحديث المستودع الموجود في $TARGET_DIR..."
    git -C "$TARGET_DIR" pull --ff-only || true
  else
    echo "📥 جاري تنزيل المستودع إلى $TARGET_DIR..."
    git clone "$REPO_URL" "$TARGET_DIR"
  fi
  cd "$TARGET_DIR"
else
  cd "$(dirname "$0")"
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "📦 Bun غير مثبت — جاري تثبيته تلقائياً..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

if ! command -v opencode >/dev/null 2>&1; then
  echo "🧠 OpenCode غير مثبت — جاري تثبيته تلقائياً..."
  curl -fsSL https://opencode.ai/install | bash || true
  export PATH="$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$PATH"
  if ! command -v opencode >/dev/null 2>&1; then
    bun install -g opencode-ai >/dev/null 2>&1 || true
  fi
  if ! command -v opencode >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    npm install -g opencode-ai >/dev/null 2>&1 || true
  fi
  if ! command -v opencode >/dev/null 2>&1 && command -v brew >/dev/null 2>&1; then
    brew install sst/tap/opencode >/dev/null 2>&1 || true
  fi
  if ! command -v opencode >/dev/null 2>&1; then
    echo "⚠️ تعذّر تثبيت OpenCode تلقائياً. ثبّته يدوياً عبر: curl -fsSL https://opencode.ai/install | bash"
  fi
fi

echo "📥 جاري تثبيت المكتبات..."
bun install

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "🎙️ تثبيت ffmpeg لتحسين ريكوردات تليجرام الصوتية..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -qq && sudo apt-get install -y ffmpeg >/dev/null 2>&1 || true
  elif command -v brew >/dev/null 2>&1; then
    brew install ffmpeg >/dev/null 2>&1 || true
  fi
fi

URL="http://127.0.0.1:${SETUP_PORT:-4321}"
(
  sleep 1.2
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  fi
) &

exec bun run src/setup.ts
