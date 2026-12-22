#!/usr/bin/env bash
# Run a server and write down how it ends, for the e2e tests (#1586): in CI the API has
# stopped partway through them with nothing in its log.
#
#   tools/watch-server.sh uvicorn horatio.app:app --port 8766
#
# All in the server's own output: a line of memory every 15 seconds, the server's and
# the machine's; the stack of every thread if it crashes (Python's faulthandler); and
# its exit status or signal. It never starts the server again, and ends as it ended.
set -u
export PYTHONFAULTHANDLER=1

note() { printf '== %s %s\n' "$(date -u +%FT%TZ)" "$*"; }

"$@" &
server=$!
asked=false
trap 'asked=true; kill -TERM "$server" 2>/dev/null' TERM INT

memory() {
  note "memory: $(awk '/^(VmRSS|VmHWM|Threads):/ { printf "%s %s%s  ", $1, $2, $3 }' "/proc/$server/status" 2>/dev/null)machine $(awk '/^(MemTotal|MemAvailable|SwapFree):/ { printf "%s %s%s  ", $1, $2, $3 }' /proc/meminfo)"
}
while kill -0 "$server" 2>/dev/null; do memory; sleep 15; done &
watcher=$!

# A signal to this script ends a `wait` early, so wait until the server is gone.
status=0
while kill -0 "$server" 2>/dev/null; do wait "$server"; status=$?; done
kill "$watcher" 2>/dev/null

how="exit status $status"
((status > 128)) && how+=" (signal $(kill -l $((status - 128)) 2>/dev/null))"
if $asked; then
  note "The server was asked to stop: $how"
else
  note "The server ended by itself: $how"
  # `oom_kill` counts what the kernel killed here for want of memory.
  note "machine now: $(cat /sys/fs/cgroup/memory.events 2>/dev/null | tr '\n' ' ')$(awk '/^(MemTotal|MemAvailable|SwapFree):/ { printf "%s %s%s  ", $1, $2, $3 }' /proc/meminfo)"
fi
exit "$status"
