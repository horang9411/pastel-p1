#!/bin/zsh
set -e

cd "$(dirname "$0")"
export PIP_DISABLE_PIP_VERSION_CHECK=1

WEB_PID=""

cleanup() {
  if [ -n "$WEB_PID" ]; then
    kill "$WEB_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if [ ! -d "node_modules" ]; then
  echo "StockFlow 웹 화면을 처음 준비합니다."
  npm install
fi

if [ ! -d ".venv" ]; then
  echo "StockFlow 연결 프로그램을 처음 준비합니다."
  python3 -m venv .venv
fi

source .venv/bin/activate
python -m pip install -q -r automation/requirements.txt

if ! curl -fsS http://localhost:3000/ >/dev/null 2>&1; then
  echo "StockFlow 웹 화면을 시작합니다."
  npm run dev -- --host 127.0.0.1 --port 3000 > .stockflow-web.log 2>&1 &
  WEB_PID=$!

  for attempt in {1..30}; do
    if curl -fsS http://localhost:3000/ >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

open -a "Google Chrome" "http://localhost:3000/#automation"

echo ""
echo "StockFlow가 실행 중입니다."
echo "이 창을 닫으면 자동화 연결이 종료됩니다."
echo ""
python automation/server.py
