#!/bin/sh
set -eu

# Disposable Compose project for Temporal release reconciliation before and after staging writes.
root=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
scratch=$(mktemp -d)
export COMPOSE_PROJECT_NAME="obrelease-$$"
export APP_PORT=$((20000 + $$ % 30000))
export WORKFLOW_POSTGRES_PASSWORD="temporary-test-password"
export WORKFLOW_ACTIVITY_TOKEN="temporary-activity-token-0123456789abcdef"
export WORKFLOW_ENGINE_TOKEN="temporary-engine-token-0123456789abcdef"
export STAGING_TARGET_TOKEN="disposable-staging-fixture-token-0123456789"
export STAGING_TARGET_ID="staging-fixture"
export OPENBOT_COORDINATED_RELEASE_TEST="${OPENBOT_COORDINATED_RELEASE_TEST:-0}"
STAGING_FIXTURE_RESOURCE_ID=
if [ "$OPENBOT_COORDINATED_RELEASE_TEST" = 1 ]; then STAGING_FIXTURE_RESOURCE_ID="${COMPOSE_PROJECT_NAME}-staging"; fi
export STAGING_FIXTURE_RESOURCE_ID
cat > "$scratch/override.yml" <<EOF
services:
  project-postgres:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: fixture
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 2s
      timeout: 3s
      retries: 30
    networks: [workflow]
  staging-fixture:
    image: openbot-blueprint-staging-fixture:local
    build:
      context: "$root"
      dockerfile: deploy/workflow/staging-fixture.Dockerfile
    environment:
      STAGING_TARGET_TOKEN: \${STAGING_TARGET_TOKEN}
      STAGING_DROP_FIRST_RECEIPT: each
      STAGING_DROP_BEFORE_FIRST_APPLY: \${OPENBOT_COORDINATED_RELEASE_TEST}
      STAGING_FIXTURE_RESOURCE_ID: \${STAGING_FIXTURE_RESOURCE_ID}
    volumes:
      - staging-data:/data
    networks: [workflow]
  workflow-fixture:
    image: ${OPENBOT_TEST_IMAGE:-openbot-blueprint-server:ab9855c19848}
    entrypoint: ["bun", "/fixture-test/release-recovery-fixture.ts"]
    environment:
      WORKFLOW_ACTIVITY_TOKEN: \${WORKFLOW_ACTIVITY_TOKEN}
      WORKFLOW_ENGINE_TOKEN: \${WORKFLOW_ENGINE_TOKEN}
      WORKFLOW_ENGINE_URL: http://workflow-worker:4310
      STAGING_TARGET_URL: http://staging-fixture:4520
      STAGING_TARGET_TOKEN: \${STAGING_TARGET_TOKEN}
      STAGING_TARGET_ID: \${STAGING_TARGET_ID}
      OPENBOT_COORDINATED_RELEASE_TEST: \${OPENBOT_COORDINATED_RELEASE_TEST}
    volumes:
      - "$root/test/integration/release-recovery-fixture.ts:/fixture-test/release-recovery-fixture.ts:ro"
      - "$root/test/integration/lead-fixture.ts:/fixture-test/lead-fixture.ts:ro"
      - "$root/blueprints/software-development:/swe-fixture:ro"
    depends_on:
      project-postgres:
        condition: service_healthy
      staging-fixture:
        condition: service_started
    networks: [workflow]
  workflow-worker:
    environment:
      OPENBOT_WORKFLOW_ACTIVITY_URL: http://workflow-fixture:4320
    depends_on:
      workflow-fixture:
        condition: service_started
volumes:
  staging-data:
EOF
compose() { docker compose -p "$COMPOSE_PROJECT_NAME" -f "$root/docker-compose.yml" -f "$scratch/override.yml" "$@"; }
cleanup() { compose down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$scratch"; }
trap cleanup EXIT HUP INT TERM
compose up -d --build --wait temporal workflow-fixture
compose up -d --no-deps --build workflow-worker

wait_for() {
  description=$1
  shift
  attempt=0
  while ! "$@" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 150 ]; then
      echo "Timed out waiting for $description." >&2
      compose logs --tail 60 workflow-fixture workflow-worker staging-fixture >&2
      exit 1
    fi
    sleep 1
  done
}

fixture_ready() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-ready"); process.exit(r.ok?0:1)'
}
start_runs() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-start",{method:"POST"}); if(!r.ok){console.error(await r.text());process.exit(1)}'
}
wait_uncertain() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-status"); const v=await r.json(); if(v.published?.state==="uncertain" && v.temporary?.state==="uncertain") process.exit(0); console.error(JSON.stringify(v)); process.exit(1)'
}
# The worker is stopped here, so read the durable effect rows instead of the gateway.
effects_held() {
  compose exec -T project-postgres psql -U postgres -d postgres -tAc \
    "select count(*) from bp_release_effects where run_id in ('release-published','release-temporary') and state='Uncertain' and receipt is null" |
    grep -qx 2
}
effects_exactly_two() {
  compose exec -T project-postgres psql -U postgres -d postgres -tAc \
    "select count(*) from bp_release_effects where run_id in ('release-published','release-temporary') and state='Confirmed' and receipt is not null" |
    grep -qx 2
}
worker_ready() {
  compose exec -T workflow-worker node -e 'const s=require("net").connect(4310,"127.0.0.1");s.on("connect",()=>{s.end();process.exit(0)});s.on("error",()=>process.exit(1))'
}
reconcile_runs() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-reconcile",{method:"POST"}); if(!r.ok){console.error(await r.text());process.exit(1)}'
}
wait_complete() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-status"); const v=await r.json(); if(v.published?.state==="complete" && v.temporary?.state==="complete") process.exit(0); console.error(JSON.stringify(v)); process.exit(1)'
}
verify_runs() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-verify"); if(!r.ok){console.error(await r.text());process.exit(1)}'
}
strategy_cases() {
  compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-strategy",{method:"POST"}); if(!r.ok){console.error(await r.text());process.exit(1)}'
}
staging_effect_count() {
  compose exec -T staging-fixture node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; const db=new DatabaseSync("/data/staging.sqlite"); const count=db.prepare("select count(*) as count from effects").get().count; db.close(); if(count!==Number(process.argv[1])){console.error(`expected ${process.argv[1]} effects, found ${count}`);process.exit(1)}' "$1"
}

wait_for "the release fixture" fixture_ready
wait_for "the workflow gateway" worker_ready
if [ "$OPENBOT_COORDINATED_RELEASE_TEST" = 1 ]; then
  fixture_post() {
    compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/"+process.argv[1],{method:"POST"}); if(!r.ok){console.error(await r.text());process.exit(1)}' "$1"
  }
  named_workflow_state() {
    compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-status"); const v=await r.json(); const s=v[process.argv[1]]; if(s?.state===process.argv[2] && (!process.argv[3] || s[process.argv[3]])) process.exit(0); console.error(JSON.stringify(v));process.exit(1)' "$1" "$2" "${3:-}"
  }
  fixture_post 'fixture-start?name=published'
  wait_for "the disconnect before the first staging write" named_workflow_state published uncertain
  staging_effect_count 0
  fixture_post 'fixture-start?name=temporary'
  wait_for "the competing release to wait on the same resource" named_workflow_state temporary waiting holdId
  compose restart --no-deps workflow-worker >/dev/null
  wait_for "the restarted worker" worker_ready
  wait_for "the release fixture after restart" fixture_ready
  fixture_post 'fixture-reconcile?name=published'
  wait_for "the first staging write with its receipt lost" staging_effect_count 1
  wait_for "the first release to remain uncertain after its write" named_workflow_state published uncertain
  compose restart --no-deps workflow-worker >/dev/null
  wait_for "the restarted worker after the write" worker_ready
  wait_for "the release fixture after the write" fixture_ready
  fixture_post 'fixture-reconcile?name=published'
  wait_for "the verified first release" named_workflow_state published complete
  fixture_post 'fixture-resume'
  wait_for "the stale release to require a new decision" named_workflow_state temporary waiting decisionId
  staging_effect_count 1
  fixture_post 'fixture-combined'
  fixture_post 'fixture-start?name=combined'
  wait_for "the combined release's uncertain effect" named_workflow_state combined uncertain
  fixture_post 'fixture-reconcile?name=combined'
  wait_for "the newly approved combined release" named_workflow_state combined complete
  for name in published combined; do
    compose exec -T workflow-fixture bun -e 'const r=await fetch("http://127.0.0.1:4320/fixture-verify?name="+process.argv[1]); if(!r.ok){console.error(await r.text());process.exit(1)}' "$name"
  done
  fixture_post 'fixture-retirement'
  staging_effect_count 2
  echo 'Shared staging: restart before and after the write recovered one effect, its competitor stayed held, stale approval produced no write, and a new verified approval advanced the target.'
  exit 0
fi
start_runs
wait_for "both deployments to become uncertain" wait_uncertain
wait_for "both staging effects to be committed but unconfirmed" effects_held

# Interrupt the worker while both runs are held on the committed-but-unconfirmed
# staging effect, then restart it and reconcile by operation ID.
compose stop workflow-worker >/dev/null
effects_held
docker start "$(compose ps -a -q workflow-worker)" >/dev/null
wait_for "the restarted workflow worker" worker_ready
reconcile_runs
wait_for "both workflows to complete after reconciliation" wait_complete
verify_runs
wait_for "both release effects to confirm exactly once" effects_exactly_two
staging_effect_count 2
strategy_cases

echo 'Release recovery: published and temporary workflows survived worker interruption with one verified staging effect each, and the strategy cases held.'
