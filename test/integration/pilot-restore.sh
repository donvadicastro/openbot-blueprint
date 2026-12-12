#!/usr/bin/env bash
# Restore the selected held pilot run on an internal Docker network. Invoke
# from the repository root with its project and run UUIDs. No host dump files.
set -euo pipefail
trap 'echo "Recovery check failed at line $LINENO." >&2' ERR
project=${1:?project UUID required}
run=${2:?held run UUID required}
uuid='^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$'
[[ $project =~ $uuid && $run =~ $uuid ]]
scope="pilot-restore-$(uuidgen | tr '[:upper:]' '[:lower:]')"
db=$scope-db
engine=$scope-engine
worker=$scope-worker
cleanup() {
  docker rm -fv "$worker" "$engine" "$db" >/dev/null 2>&1 || true
  docker network rm "$scope" >/dev/null 2>&1 || true
}
trap cleanup EXIT
image() { docker inspect --format '{{.Image}}' "$(docker compose ps -q "$1")"; }
live_sql() { docker compose exec -T postgres sh -c 'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "$1"; }
copy_sql() { docker exec "$db" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d product -c "$1"; }
binding="select p.installation_id,v.provider_id,v.source_revision from bp_projects p join bp_project_vms v on v.project_id=p.id where p.id='$project' and p.state='Operational' and v.state='Ready'"
IFS='|' read -r installation vm revision <<< "$(live_sql "$binding")"
[[ -n $vm && -n $revision ]]
workflow=$(node -e 'console.log("openbot-"+require("crypto").createHash("sha256").update(JSON.stringify(process.argv.slice(1))).digest("hex"))' "$installation" "$project" "$run")
snapshot() { "$@" temporal workflow query --address 127.0.0.1:7233 --namespace default --workflow-id "$workflow" --type snapshot -o json; }
original=$(snapshot docker compose exec -T temporal)
node -e 'if(JSON.parse(process.argv[1]).queryResult[0].state!=="uncertain") process.exit(1)' "$original"
# Fingerprint all revision rows including payloads, and the exact activity receipt.
manifest="select md5(string_agg(md5(to_jsonb(r)::text),'' order by r.id)) from bp_artifact_revisions r where project_id='$project';
select state,attempt,request_digest,outcome is null from bp_phase_activity_receipts where project_id='$project' and run_id='$run' order by occurrence_id,attempt;
$binding"
before=$(live_sql "$manifest")
[[ $before == *'Running|'* ]]
docker network create --internal "$scope" >/dev/null
docker run -d --name "$db" --network "$scope" --network-alias restore-db -e POSTGRES_PASSWORD=disposable "$(image postgres)" >/dev/null
await_ready() {
  local i
  for ((i=0;i<90;i++)); do if "$@" >/dev/null 2>&1; then return; fi; sleep 1; done
  echo "Recovery service did not become ready." >&2; return 1
}
await_ready docker exec -e PGPASSWORD=disposable "$db" psql -h 127.0.0.1 -U postgres -c 'select 1' || exit 1
for database in product temporal temporal_visibility; do
  docker exec "$db" createdb -U postgres "$database"
  if [[ $database == product ]]; then
    docker compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"'
  else
    docker compose exec -T workflow-postgres pg_dump -Fc -U temporal "$database"
  fi | docker exec -i "$db" pg_restore -U postgres --no-owner --no-acl --exit-on-error -d "$database"
done
[[ $(copy_sql "$manifest") == "$before" ]]
docker exec "$db" psql -U postgres -d temporal -v ON_ERROR_STOP=1 -qc 'delete from cluster_membership'
docker run -d --name "$engine" --network "$scope" -e DB=postgres12 -e DB_PORT=5432 -e POSTGRES_USER=postgres \
  -e POSTGRES_PWD=disposable -e SQL_PASSWORD=disposable -e POSTGRES_SEEDS=restore-db -e BIND_ON_IP=0.0.0.0 \
  -e SKIP_DB_CREATE=true -e SKIP_SCHEMA_SETUP=true -e SKIP_DEFAULT_NAMESPACE_CREATION=true "$(image temporal)" >/dev/null
await_ready docker exec "$engine" temporal operator cluster health --address 127.0.0.1:7233
# The replay worker has no route to the original app, model or VM provider.
docker run -d --name "$worker" --network "$scope" -e TEMPORAL_ADDRESS="$engine:7233" \
  -e OPENBOT_WORKFLOW_ACTIVITY_URL=http://127.0.0.1:1 -e WORKFLOW_ACTIVITY_TOKEN=disposable-restore-activity-fixture-only \
  -e WORKFLOW_ENGINE_TOKEN=disposable-restore-gateway-fixture-only "$(image workflow-worker)" >/dev/null
snapshot_matches() { [[ $(snapshot docker exec "$engine") == "$original" ]]; }
await_ready snapshot_matches
IFS='|' read -r installation vm revision <<< "$(copy_sql "$binding")"
docker compose exec -T server bun -e '
const [installation,projectId,vm,revision]=process.argv.slice(1);
async function read(path) {
  const r=await fetch(new URL(path,process.env.WORKSPACE_PROVIDER_URL),{method:"POST",redirect:"error",
    headers:{authorization:"Bearer "+process.env.WORKSPACE_PROVIDER_TOKEN,"content-type":"application/json"},
    body:JSON.stringify({installationId:process.env.WORKSPACE_PROVIDER_INSTALLATION_ID||installation,projectId}),signal:AbortSignal.timeout(30000)});
  if(!r.ok) throw Error("Workspace binding check failed ("+r.status+")"); return r.json();
}
const health=await read("/check"), source=await read("/source");
if(!health.ready||!health.isolated||health.id!==vm||!source.hasProject||source.revision!==revision) throw Error("Restored workspace binding mismatch");
' "$installation" "$project" "$vm" "$revision"
[[ $(live_sql "$manifest") == "$before" && $(copy_sql "$manifest") == "$before" ]]
[[ $(snapshot docker compose exec -T temporal) == "$original" ]]
echo "Pilot artifact revisions, VM binding, activity receipts and held Temporal state verified in disposable restore."
