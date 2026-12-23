#!/bin/bash
# Open a shell on the docker host Horatio is deployed to, or run one command there:
#   deploy/ssh-host.sh
#   deploy/ssh-host.sh docker logs --tail 50 horatio-api
# As with ssh, the host's shell reads the command, so quote for it: 'ls /var/log/*.gz'.
# Needs what deploy.sh does: gcloud signed in, jq, and the host's SSH key.
set -euo pipefail
SSH_KEY_PATH="${HOME}/.ssh/ansible_gce_key"
fail() { echo "ERROR: $*" >&2; exit 2; }

[[ -f "$SSH_KEY_PATH" ]] || fail "SSH key $SSH_KEY_PATH not found (the infra repo's ansible key)."
HOST_IP=$(gcloud storage cat gs://mtracey-tofu-state/infra/default.tfstate | jq -r '.outputs.host_ip.value') || HOST_IP=""
[[ -n "$HOST_IP" && "$HOST_IP" != null ]] || fail "Could not read the host IP from the infra Tofu state."
# A host seen for the first time is trusted; one whose key has changed is refused.
exec ssh -i "$SSH_KEY_PATH" -o StrictHostKeyChecking=accept-new "ansible@$HOST_IP" "$@"
