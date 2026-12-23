#!/usr/bin/env bash
# Run a server and write down how it ends, for the e2e tests (#1586): in CI the API has
# stopped partway through them with nothing in its log.
#
#   tools/watch-server.sh uvicorn horatio.app:app --port 8766
#
# All in the server's own output: every 15 seconds a line of memory, the server's and
# the machine's, and one of the space left on the disks it uses (#1612), with what takes
# the most once one is nearly full; the stack of every thread if it crashes (Python's
# faulthandler); and its exit status or signal. It never starts the server again, and ends as it ended.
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

# Where the server writes: here, temporary files, and its uploads and map tiles if set.
folders=()
for folder in "$PWD" "${TMPDIR:-/tmp}" "${HORATIO_UPLOAD_DIR:-}" "${HORATIO_MAP_TILES_DIR:-}"; do
  [[ -d "$folder" ]] && folders+=("$folder")
done
LOW_KB=$((1024 * 1024))

# Each disk once, however many of the folders are on it. A full one can have space left
# and no inodes, so both.
disk() {
  note "disk: $(df -h --output=target,avail,size,pcent,ipcent "${folders[@]}" 2>/dev/null | tail -n +2 | sort -u |
    awk '{ printf "%s%s %s free of %s (%s used, inodes %s)", sep, $1, $2, $3, $4, $5; sep = "; " }')"
}

# The biggest folders on each disk with under 1 GB left. Fails if there is none.
disk_low() {
  local target free found=1
  while read -r free target; do
    ((free < LOW_KB)) || continue
    found=0
    note "DISK NEARLY FULL: $target has $((free / 1024)) MB left. The biggest folders of the server's on it:"
    for folder in "${folders[@]}"; do
      [[ "$(df --output=target "$folder" 2>/dev/null | tail -n 1)" == "$target" ]] || continue
      timeout 10 du -xhd 2 "$folder" 2>/dev/null
    done | sort -u | sort -rh | head -n 10
  done < <(df -k --output=avail,target "${folders[@]}" 2>/dev/null | tail -n +2 | sort -u)
  return "$found"
}

watch() {
  local warned=false
  while kill -0 "$server" 2>/dev/null; do
    memory
    disk
    if ! $warned && disk_low; then warned=true; fi
    sleep 15
  done
}
watch &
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
  disk
  disk_low
fi
exit "$status"
