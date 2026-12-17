#!/bin/sh
# Browser fixture suite for the project chat, menus and theme.
#
# Usage: chat-ui.sh [--revision <40-character OpenBot commit>]
#   OPENBOT_REVISION in the environment is equivalent to --revision.
# Without either, the revision pinned in deploy/openbot/upstream.json is built, so the same fixture suite
# validates the deployed build and, with an override, a newer compatible OpenBot candidate.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
revision=${OPENBOT_REVISION:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --revision)
      if [ "$#" -lt 2 ]; then echo '--revision needs a commit.' >&2; exit 2; fi
      revision=$2
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

pinned_revision=$(sed -n 's/^ *"revision": *"\([^"]*\)".*/\1/p' "$root/deploy/openbot/upstream.json")
repository=$(sed -n 's/^ *"repository": *"\([^"]*\)".*/\1/p' "$root/deploy/openbot/upstream.json")
source_of_revision='override'
if [ -z "$revision" ]; then
  revision=$pinned_revision
  source_of_revision='deploy/openbot/upstream.json'
fi
# A full commit keeps the reported revision exact and out of the build-context URL syntax.
case "$revision" in
  *[!0-9a-f]* | '') echo 'The OpenBot revision must be a full 40-character lowercase commit hash.' >&2; exit 2 ;;
esac
if [ "${#revision}" -ne 40 ]; then
  echo 'The OpenBot revision must be a full 40-character lowercase commit hash.' >&2
  exit 2
fi
case "$repository" in
  https://github.com/*) ;;
  *) echo "Unexpected OpenBot repository in upstream.json: $repository" >&2; exit 2 ;;
esac

scratch=$(mktemp -d)
container="openbot-chat-ui-$$"
image="openbot-blueprint-chat-ui-test:$(printf %s "$revision" | cut -c1-12)"
chrome=${CHROME_BIN:-'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}
cleanup() {
  docker stop "$container" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT HUP INT TERM
if [ ! -x "$chrome" ]; then
  echo 'Set CHROME_BIN to a Chrome or Chromium executable.' >&2
  exit 1
fi

echo "OpenBot revision under test: $revision ($source_of_revision; deployed pin $pinned_revision)"
docker buildx build --load --target app-build \
  --label "org.openbot.revision=$revision" \
  --build-context "openbot-source=${repository%.git}.git#$revision" \
  -t "$image" -f "$root/deploy/openbot/server.Dockerfile" "$root" >/dev/null
built=$(docker image inspect --format '{{ index .Config.Labels "org.openbot.revision" }}' "$image")
if [ "$built" != "$revision" ]; then
  echo "Built image reports revision $built, expected $revision." >&2
  exit 1
fi

# Inspect the installed sidebar because the browser fixture renders the project components separately.
docker run --rm --entrypoint sh "$image" -ec '
  sidebar=/app/app/src/components/app-sidebar/app-sidebar.tsx
  if grep -Eq "<Channel(Row|Pagination)|Search conversations|useInfiniteQuery\(channelListQueryOptions" "$sidebar"; then
    echo "The installed sidebar still contains the native conversation list." >&2
    exit 1
  fi
  grep -q "<ProjectsMenu" "$sidebar"
  grep -q "<BotsMenu" "$sidebar"
'

docker run -d --rm --name "$container" -p 127.0.0.1::5174 \
  -v "$root/test/integration/chat-ui/harness.html:/app/app/harness.html:ro" \
  -v "$root/test/integration/chat-ui/harness.tsx:/app/app/harness.tsx:ro" \
  -v "$root/test/integration/chat-ui/recovery.html:/app/app/recovery.html:ro" \
  -v "$root/test/integration/chat-ui/recovery.tsx:/app/app/recovery.tsx:ro" \
  --entrypoint sh "$image" -c 'cd /app/app && bun node_modules/vite/bin/vite.js --host 0.0.0.0 --port 5174 --strictPort' >/dev/null
address=$(docker port "$container" 5174/tcp)
port=${address##*:}
attempt=0
until curl -fsS "http://127.0.0.1:$port/harness.html" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then docker logs "$container" >&2; exit 1; fi
  sleep 1
done

# Load one fixture page in headless Chrome at a window size and require its PASS marker.
run_page() {
  name=$1
  query=$2
  size=$3
  "$chrome" --headless=new --disable-gpu --no-first-run --no-default-browser-check \
    --window-size="$size" --user-data-dir="$scratch/$name-profile" --virtual-time-budget=30000 --dump-dom \
    "http://127.0.0.1:$port/$query" >"$scratch/$name.html" 2>"$scratch/$name-chrome.log"
  if ! rg -q 'data-test-result="PASS"' "$scratch/$name.html"; then
    echo "Fixture $name failed at $size." >&2
    cat "$scratch/$name.html" >&2
    cat "$scratch/$name-chrome.log" >&2
    exit 1
  fi
}

# The same fixture suite runs at desktop and narrow widths. 500 is the smallest window Chrome honors.
run_page harness-desktop 'harness.html?viewport=desktop' 1280,900
run_page harness-narrow 'harness.html?viewport=narrow' 500,900
run_page recovery 'recovery.html' 1280,900
echo "Projects page recovery control and project creation recovery passed in Chrome."
echo 'Chat UI fixture: QA progress, structured role fields, release evidence, approval, verified outcome, and recovery passed in Chrome.'
echo 'Chat UI fixture: Projects and Bots menus, archive navigation, creation, project details, earlier messages and theme passed at desktop and narrow widths.'
echo 'Chat UI fixture: scored replies, typed entry details, review questions and system notices passed at desktop and narrow widths.'
echo "Chat UI suite passed on OpenBot revision $revision."
