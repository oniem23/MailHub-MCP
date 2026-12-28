#!/bin/zsh

PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$PROJECT_DIR" || exit 1

npm_bin=""
for candidate in /opt/homebrew/bin /usr/local/bin; do
  if [[ -x "$candidate/npm" && -x "$candidate/node" ]]; then
    npm_bin="$candidate/npm"
    node_bin="$candidate/node"
    path_prefix="$candidate"
    break
  fi
done
if [[ -z "$npm_bin" ]]; then
  npm_bin="$(command -v npm 2>/dev/null || true)"
  if [[ -n "$npm_bin" ]]; then
    path_prefix="${npm_bin:h}"
  fi
fi

if [[ -n "$path_prefix" ]]; then
  export PATH="$path_prefix:$PATH"
fi
node_bin="$(command -v node 2>/dev/null || true)"
npm_bin="$(command -v npm 2>/dev/null || true)"

if [[ -z "$node_bin" || -z "$npm_bin" ]]; then
  echo "Ошибка: node или npm не найден. Установи Node.js 22.12 или новее."
  read -r "?Нажми Enter, чтобы закрыть это окно..."
  exit 1
fi
if ! node --version >/dev/null 2>&1 || ! npm --version >/dev/null 2>&1; then
  echo "Ошибка: не удалось запустить node или npm. Проверь установку Node.js."
  read -r "?Нажми Enter, чтобы закрыть это окно..."
  exit 1
fi

if [[ ! -f .env ]]; then
  echo "Ошибка: файл .env не найден. Сначала создай его по инструкции в README.md."
  read -r "?Нажми Enter, чтобы закрыть это окно..."
  exit 1
fi

echo "Сборка MCP-сервера..."
if ! "$npm_bin" run build; then
  echo "Сборка завершилась с ошибкой; сервер не запущен."
  read -r "?Нажми Enter, чтобы закрыть это окно..."
  exit 1
fi

echo
echo "Запуск MCP-сервера. Для остановки нажми Ctrl+C."
"$npm_bin" start
server_exit_code=$?

if (( server_exit_code != 0 )); then
  echo "Сервер завершился с кодом $server_exit_code."
fi
read -r "?Нажми Enter, чтобы закрыть это окно..."
