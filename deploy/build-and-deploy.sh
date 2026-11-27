#!/usr/bin/env bash
set -euo pipefail

if (( $# > 1 )) || [[ ${1:-} == -* ]]; then
  printf 'Usage: %s [user@ssh-host]\n' "${0##*/}" >&2
  exit 2
fi

remote=${1:-}
image=cg-poker:local
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Use the same Compose service and health checks on either host.
start_app='
if ! docker compose up -d --no-build --pull never --force-recreate --wait --wait-timeout 120 app; then
  docker compose ps --all || true
  docker compose logs --tail 80 app || true
  exit 1
fi
docker compose ps
'

if [[ -z $remote ]]; then
  docker compose config --quiet
  docker compose build app
  printf 'Starting CG Poker. Restarting clears active rooms and matches.\n'
  bash -c "$start_app"
  exit
fi

printf 'Checking Docker and Compose on %s...\n' "$remote"
platform=$(ssh "$remote" 'docker compose version >/dev/null && docker version --format "{{.Server.Os}}/{{.Server.Arch}}"')
case "$platform" in
  linux/amd64|linux/arm64) ;;
  *) printf 'Unsupported remote platform: %s\n' "$platform" >&2; exit 1 ;;
esac

printf 'Building %s for %s...\n' "$image" "$platform"
docker build --platform "$platform" --tag "$image" .

printf 'Uploading %s to %s...\n' "$image" "$remote"
docker save "$image" | gzip | ssh "$remote" 'bash -o pipefail -c "gunzip | docker load"'

printf 'Starting CG Poker on %s. Restarting clears active rooms and matches.\n' "$remote"
ssh "$remote" 'set -eu
mkdir -p "$HOME/cg-poker"
cd "$HOME/cg-poker"
config=$(mktemp ./docker-compose.XXXXXX)
trap '\''rm -f -- "$config"'\'' EXIT
cat > "$config"
docker compose -f "$config" config --quiet
mv -- "$config" docker-compose.yaml
'"$start_app" < docker-compose.yaml
