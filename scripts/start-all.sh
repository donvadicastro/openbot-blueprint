#!/bin/sh
# Build in Docker, restart the host workspace provider, then bring up the Compose stack.
# The provider must run on the host (it drives Lima VMs); everything else is Docker.
set -eu
cd "$(dirname "$0")/.."

# Build dist/ in a container; node_modules stays in a Docker volume, never on the host
docker run --rm -v "$PWD:/app" -v openbot-blueprint-build-modules:/app/node_modules -w /app \
  node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund && npm run build'

# Stop the previous provider only if the process on its port is ours
port="${WORKSPACE_PROVIDER_PORT:-4511}"
old="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
if [ -n "$old" ]; then
  case "$(ps -o command= -p "$old")" in
    *workspace-provider/server.js*) kill "$old"; sleep 1 ;;
    *) echo "Port $port is held by another process ($old); not stopping it." >&2; exit 1 ;;
  esac
fi

# Start the provider in the background with the repository environment
set -a; . ./.env; set +a
export BLUEPRINT_INSTALLATION_ID="${WORKSPACE_PROVIDER_INSTALLATION_ID:-openbot-blueprint}"
nohup node dist/deploy/workspace-provider/server.js >.provider.log 2>&1 &
new=$!
sleep 2
kill -0 "$new" 2>/dev/null || { echo "Provider failed to start:" >&2; tail -20 .provider.log >&2; exit 1; }
echo "Provider running (PID $new, log: .provider.log)"

# Build and start the Compose stack
docker compose --profile build-only build implementer-upstream
docker compose build
docker compose up -d --force-recreate
