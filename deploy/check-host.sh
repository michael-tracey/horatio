#!/bin/bash
# Say how the docker host Horatio is deployed to is: its disks and what fills them, its
# memory, Horatio's containers and newest backup, and whether there is room to deploy.
#   deploy/check-host.sh
# Changes nothing there. Ends with 0 if there is room, 1 if there isn't, and anything
# else if it couldn't tell. Needs what ssh-host.sh does.
set -euo pipefail

"$(dirname "$0")/ssh-host.sh" bash -s <<'HOST'
set -u
title() { printf '\n== %s\n' "$*"; }
# In a function, so all of this has arrived before any of it runs.
check() {
  app_dir=/opt/docker-apps/horatio
  tiles=/var/www/horatio-map-tiles
  cache=/var/cache/horatio-map-tiles
  # What maps need free (deploy/README.md, "The maps bucket"), besides the new image.
  maps_mb=1000

  docker_dir=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
  docker_dir=${docker_dir:-/var/lib/docker}

  title "Disks"
  df -h --output=target,size,used,avail,pcent,ipcent / /var/www /var/cache "$docker_dir" 2>/dev/null |
    awk 'NR == 1 { sub(/IUse%/, "Inodes"); print; next } !seen[$0]++'

  title "What takes the space"
  for path in "$app_dir"/{postgres,uploads,backups,dark-pack} "$tiles" "$cache" "$docker_dir" /var/log; do
    sudo -n test -d "$path" && sudo -n du -xsh "$path" 2>/dev/null
  done | sort -rh
  echo
  docker system df

  title "Map tiles"
  bucket=$(sudo -n sed -n 's/^HORATIO_MAPS_BUCKET=//p' "$app_dir/app.env" 2>/dev/null)
  echo "Maps bucket: ${bucket:-not set, so tiles stay on this disk}"
  echo "Cities on this disk: $(sudo -n find "$tiles" -maxdepth 1 -name '*.pmtiles' 2>/dev/null | wc -l)"

  title "Memory"
  free -m

  title "Horatio"
  docker ps -a --filter name=horatio --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
  echo
  docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' horatio-api horatio-db 2>/dev/null
  echo
  echo "Answers at /api/health: $(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:8100/api/health)"
  newest=$(sudo -n find "$app_dir/backups" -name 'horatio-*.sql.gz' -printf '%TY-%Tm-%Td %TH:%TM  %f\n' 2>/dev/null | sort | tail -n 1)
  echo "Newest database backup: ${newest:-none found}"

  title "Room to deploy"
  image=$(docker inspect --type container --format '{{.Image}}' horatio-api 2>/dev/null)
  image_mb=0
  [[ -n "$image" ]] && image_mb=$(($(docker image inspect --format '{{.Size}}' "$image") / 1000000))
  need=$((maps_mb + image_mb))
  verdict=0
  for path in "$docker_dir" /var/www /var/cache; do
    free=$(df -BMB --output=avail "$path" 2>/dev/null | tail -n 1 | tr -dc 0-9)
    if [[ -z "$free" ]]; then
      echo "Couldn't tell how much is free at $path."
      exit 3
    fi
    if ((free < need)); then
      echo "NOT ENOUGH at $path: $free MB free."
      verdict=1
    fi
  done
  echo "A deploy needs about $need MB: $maps_mb MB for maps and $image_mb MB for the new image, beside the old one."
  ((verdict == 0)) && echo "There is room."
  exit "$verdict"
}
check </dev/null
HOST
