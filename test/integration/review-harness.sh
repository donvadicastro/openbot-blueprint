#!/bin/sh
set -eu

: "${OPENBOT_TEST_IMAGE:?Set OPENBOT_TEST_IMAGE to the pinned server overlay image}"
network="ob-review-$$"
postgres="ob-review-db-$$"
cleanup() {
  docker rm -f "$postgres" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create "$network" >/dev/null
docker run -d --rm --name "$postgres" --network "$network" --network-alias postgres \
  -e POSTGRES_PASSWORD=probe pgvector/pgvector:pg17 >/dev/null
attempt=0
until docker exec "$postgres" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -gt 30 ]; then exit 1; fi
  sleep 1
done
docker exec -i "$postgres" psql -U postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create table users (id text primary key, name text);
create table channels (id text primary key, deleted_at timestamptz);
create table channel_agents (channel_id text, agent_id text);
create table channel_memberships (channel_id text, user_id text);
insert into users values ('owner', 'Project Owner');
SQL

docker run --rm --network "$network" --entrypoint bun -e LIVE_REVIEW_MODEL -e LIVE_MODEL -e OPENAI_BASE_URL \
  -v "$PWD/test/integration/review-harness:/review-harness:ro" \
  -v "$PWD/blueprints/software-development:/fixture:ro" \
  -v "$PWD/deploy/openbot/product/migrations:/app/server/src/product/migrations:ro" \
  "$OPENBOT_TEST_IMAGE" /review-harness/run.ts "$@"
