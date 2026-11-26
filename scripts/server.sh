#!/usr/bin/env bash
# Local Ecomm Sync server: start, stop, restart, status, logs.
#
#   ./scripts/server.sh start      start in the background (http://localhost:8787/admin)
#   ./scripts/server.sh stop       stop it and every process it started
#   ./scripts/server.sh restart    stop, then start (picks up .dev.vars and code changes)
#   ./scripts/server.sh status     show whether it is running
#   ./scripts/server.sh logs       follow the server log (Ctrl+C to leave)
#
# Set PORT to use another port, e.g. PORT=8788 ./scripts/server.sh start

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="${ROOT}/server"
RUN="${ROOT}/.run"
PORT="${PORT:-8787}"
PID_FILE="${RUN}/server.pid"
LOG_FILE="${RUN}/server.log"
URL="http://localhost:${PORT}"

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# Every process that belongs to this server: anything started from server/
# (pnpm, wrangler, workerd, esbuild) plus whatever is listening on the port.
server_pids() {
  {
    pgrep -f "${SERVER}/node_modules" 2>/dev/null
    pgrep -f "pnpm.*-C ${SERVER}" 2>/dev/null
    pgrep -f "wrangler.*dev.*--port ${PORT}" 2>/dev/null
    lsof -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null
    [ -f "${PID_FILE}" ] && cat "${PID_FILE}" 2>/dev/null
  } | grep -E '^[0-9]+$' | sort -u | while read -r pid; do
    [ "${pid}" != "$$" ] && kill -0 "${pid}" 2>/dev/null && echo "${pid}"
  done
}

is_up() {
  curl -s -m 2 "${URL}/health" 2>/dev/null | grep -q '"ok":true'
}

do_status() {
  local pids
  pids="$(server_pids | tr '\n' ' ')"
  if is_up; then
    say "Running at ${URL}/admin"
    say "Processes: ${pids:-unknown}"
  elif [ -n "${pids}" ]; then
    say "Processes found but the server isn't answering yet: ${pids}"
    say "Check the log: ./scripts/server.sh logs"
  else
    say "Stopped."
  fi
}

do_stop() {
  local pids left i
  pids="$(server_pids | tr '\n' ' ')"
  if [ -z "${pids}" ]; then
    say "Already stopped."
    rm -f "${PID_FILE}"
    return 0
  fi
  say "Stopping processes: ${pids}"
  # shellcheck disable=SC2086
  kill -TERM ${pids} 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do
    left="$(server_pids | tr '\n' ' ')"
    [ -z "${left}" ] && break
    sleep 0.5
  done
  left="$(server_pids | tr '\n' ' ')"
  if [ -n "${left}" ]; then
    say "Forcing: ${left}"
    # shellcheck disable=SC2086
    kill -KILL ${left} 2>/dev/null
    sleep 0.5
  fi
  rm -f "${PID_FILE}"
  if [ -n "$(server_pids)" ]; then
    fail "some processes are still running: $(server_pids | tr '\n' ' ')"
  fi
  say "Stopped."
}

do_start() {
  if is_up || [ -n "$(server_pids)" ]; then
    say "Already running. Use: ./scripts/server.sh restart"
    do_status
    return 0
  fi
  [ -f "${SERVER}/.dev.vars" ] || fail "server/.dev.vars is missing. Copy server/.dev.vars.example and set ADMIN_TOKEN."
  command -v pnpm >/dev/null || fail "pnpm is not installed."
  mkdir -p "${RUN}"

  if [ ! -d "${SERVER}/node_modules" ]; then
    say "Installing packages..."
    (cd "${SERVER}" && pnpm install) || fail "pnpm install failed."
  fi

  say "Updating the local database..."
  (cd "${SERVER}" && pnpm exec wrangler d1 migrations apply ecomm-sync --local >>"${LOG_FILE}" 2>&1) ||
    fail "database update failed. See ${LOG_FILE}"

  say "Starting on port ${PORT}..."
  printf '\n----- start %s -----\n' "$(date '+%d-%b %H:%M:%S')" >>"${LOG_FILE}"
  # exec: the background job is the server itself, holding no handle on this
  # script's output, so start returns cleanly even inside a pipe.
  (cd "${SERVER}" && exec nohup pnpm exec wrangler dev --port "${PORT}" --local >>"${LOG_FILE}" 2>&1 </dev/null) &
  echo $! >"${PID_FILE}"

  local i
  for i in $(seq 1 60); do
    if is_up; then
      say "Running at ${URL}/admin"
      say "Log: ${LOG_FILE}"
      return 0
    fi
    if ! kill -0 "$(cat "${PID_FILE}" 2>/dev/null)" 2>/dev/null && [ -z "$(server_pids)" ]; then
      tail -n 20 "${LOG_FILE}" >&2
      fail "the server exited while starting (log above)."
    fi
    sleep 0.5
  done
  tail -n 20 "${LOG_FILE}" >&2
  fail "the server didn't answer within 30 seconds (log above)."
}

do_logs() {
  [ -f "${LOG_FILE}" ] || fail "no log yet. Start the server first."
  tail -n 50 -f "${LOG_FILE}"
}

case "${1:-}" in
  start) do_start ;;
  stop) do_stop ;;
  restart) do_stop && do_start ;;
  status) do_status ;;
  logs) do_logs ;;
  *)
    say "Usage: ./scripts/server.sh {start|stop|restart|status|logs}"
    exit 2
    ;;
esac
