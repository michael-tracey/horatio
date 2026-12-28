#!/bin/bash
# Checks a new horatio.conf with the rest of this host's nginx config, before it takes the
# old one's place (#1601). playbook.yml runs it on the host, as root:
#
#   check-nginx.sh FILE
#
# It copies /etc/nginx to a temporary folder, puts FILE there as Horatio's site, and runs
# `nginx -t` on the copy. If that fails the deploy stops, with the config in use as it was:
# a broken one left in place would stop nginx, for every site on the host, at its next
# reload or restart. It changes nothing outside the folder.
set -euo pipefail

[[ $# -eq 1 && -f "$1" ]] || { echo "usage: check-nginx.sh FILE" >&2; exit 2; }

copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
# -L: the enabled sites and modules are links.
cp -rL /etc/nginx/. "$copy/"
mkdir -p "$copy/sites-enabled"
cp "$1" "$copy/sites-enabled/horatio.conf"
# Includes by their whole path would read the config in use.
grep -rlZ /etc/nginx/ "$copy" | xargs -0r sed -i "s#/etc/nginx/#$copy/#g"

nginx -t -c "$copy/nginx.conf"
