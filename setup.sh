#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "🤖 جاري تجهيز بيئة بوت المعلم رشدان..."

export PATH="$HOME/.bun/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  echo "📦 Bun غير مثبت — جاري تثبيته تلقائياً..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

echo "📥 جاري تثبيت المكتبات..."
bun install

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
