#!/bin/sh
# Sprint Desk on macOS and Linux (installed by install.sh as <install folder>/sprint-desk, linked from
# ~/.local/bin/sprint-desk):
#
#   sprint-desk [start]   start it (in this terminal when it isn't set to start at login)
#   sprint-desk stop | restart | status | open | logs
#   sprint-desk update    get the latest release (Settings > Updates does the same)
#   sprint-desk uninstall
#   sprint-desk run       what the login service runs: the server, restarted into an update when it asks
set -eu

self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in /*) self=$target ;; *) self=$(dirname "$self")/$target ;; esac
done
root=$(cd "$(dirname "$self")" && pwd -P)
REPO="__REPO__"
LABEL=com.sprint-desk
UNIT=sprint-desk.service
RESTART_CODE=75

field() { sed -n "s/.*\"$1\": *\"\{0,1\}\([^\",}]*\)\"\{0,1\}.*/\1/p" "$root/install.json" | head -n 1; }
mode=$(field mode)
port=$(field port)
url=$(field url)
logs="$root/data/logs"

up() { curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$port/api/updates" 2>/dev/null; }

run() {
  mkdir -p "$logs"
  # Under the login service there's no terminal: keep a log (the last one is kept as server.log.1).
  if [ ! -t 1 ]; then
    [ -f "$logs/server.log" ] && [ "$(wc -c <"$logs/server.log")" -gt 5000000 ] && mv -f "$logs/server.log" "$logs/server.log.1"
    exec >>"$logs/server.log" 2>&1
  fi
  while :; do
    # An update the server downloaded (Settings > Updates) waits beside the app as app.next.
    if [ -d "$root/app.next" ]; then
      rm -rf "$root/app.old"
      if mv "$root/app" "$root/app.old" && mv "$root/app.next" "$root/app"; then
        rm -rf "$root/app.old"
        # The new release's copy of this command (written beside, then moved over: this one keeps running).
        cp "$root/app/installer/posix/sprint-desk.sh" "$root/.sprint-desk.new" && chmod 755 "$root/.sprint-desk.new" && mv -f "$root/.sprint-desk.new" "$root/sprint-desk"
        echo "Sprint Desk: updated"
      elif [ -d "$root/app.old" ] && [ ! -d "$root/app" ]; then
        mv "$root/app.old" "$root/app"
      fi
    fi
    code=0
    "$root/node/bin/node" "$root/app/server.js" || code=$?
    [ "$code" -eq "$RESTART_CODE" ] || exit "$code"
  done
}

open_page() {
  if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then open "$url"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 &
  else echo "$url"
  fi
}

case "${1:-start}" in
  run) run ;;
  start)
    if [ "$mode" = login ]; then
      case "$(uname -s)" in
        Darwin) launchctl kickstart "gui/$(id -u)/$LABEL" ;;
        *) systemctl --user start "$UNIT" ;;
      esac
      echo "Sprint Desk is starting at $url"
    elif up; then
      echo "Sprint Desk is already running at $url"
    else
      echo "Sprint Desk at $url (Ctrl+C stops it)"
      run
    fi
    ;;
  stop)
    if [ "$mode" = login ]; then
      case "$(uname -s)" in
        Darwin) launchctl kill TERM "gui/$(id -u)/$LABEL" ;;
        *) systemctl --user stop "$UNIT" ;;
      esac
    else
      echo "Sprint Desk runs in the terminal you started it from: press Ctrl+C there."
    fi
    ;;
  restart)
    if [ "$mode" = login ]; then
      case "$(uname -s)" in
        Darwin) launchctl kickstart -k "gui/$(id -u)/$LABEL" ;;
        *) systemctl --user restart "$UNIT" ;;
      esac
    else
      echo "Sprint Desk runs in the terminal you started it from: stop it there and start it again."
    fi
    ;;
  status)
    if up; then echo "Sprint Desk is running at $url"; else echo "Sprint Desk isn't running"; exit 3; fi
    ;;
  open) open_page ;;
  logs)
    if [ "$mode" = login ] && [ "$(uname -s)" != Darwin ] && [ ! -f "$logs/server.log" ]; then journalctl --user -u "$UNIT" -f
    else tail -n 60 -f "$logs/server.log"
    fi
    ;;
  update)
    shift
    curl -fsSL "https://github.com/$REPO/releases/latest/download/install.sh" | sh -s -- "$@"
    ;;
  uninstall)
    shift
    exec "$root/node/bin/node" "$root/app/installer/posix/setup.mjs" --uninstall "$@"
    ;;
  *)
    echo "Usage: sprint-desk [start|stop|restart|status|open|logs|update|uninstall]" >&2
    exit 2
    ;;
esac
