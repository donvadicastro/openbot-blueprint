export const draftBindingPattern = /^[a-f0-9]{64}$/;
export const gitRevisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

// The project VM user owns the shared store and the draft parents. Only the
// draft's dedicated account may write its checkout. The source anchor selects
// the shared store even when a project later imports a replacement baseline.
export const prepareGuestDraft = `set -eu
binding="$1"; source="$2"; previous="${'${3:-}'}"; deployed="${'${4:-}'}"
state="$HOME/.openbot"
draft="/var/lib/openbot-drafts/$binding"
checkout="$draft/checkout"
user="obd-$(printf '%.24s' "$binding")"
mirror="$state/source-git/$source"
test "$(cat "$state/source-revision" 2>/dev/null || true)" = "$source" || { echo stale; exit 0; }
if [ -f "$draft/base-commit" ]; then
  test "$(cat "$draft/source-revision")" = "$source" || { echo stale; exit 0; }
  printf 'ready %s\\n' "$(cat "$draft/base-commit")"
  exit 0
fi
base=$(cat "$state/base-commit" 2>/dev/null || true)
if [ -z "$base" ] && [ "${'$'}{#source}" -eq 40 ]; then base="$source"; fi
case "$base" in ''|*[!a-f0-9]*) echo no-baseline; exit 0;; esac
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1
git_safe() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
if [ ! -d "$mirror" ]; then
  mkdir -p "$state/source-git"
  temp=$(mktemp -d "$state/source-git/import-XXXXXXXX")
  trap 'rm -rf -- "$temp"' EXIT
  seed_ref="refs/openbot-draft-seed/$source"
  sudo -n ip netns exec openbot-project runuser -u openbot-project -- setpriv --no-new-privs -- env \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 sh -eu -c '
      repository="$1"; commit="$2"; ref="$3"
      git_safe() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false -C "$repository" "$@"; }
      git_safe cat-file -e "$commit^{commit}"
      git_safe update-ref "$ref" "$commit"
      git_safe bundle create - "$ref"
      git_safe update-ref -d "$ref" "$commit"
    ' openbot-draft-seed "$HOME/project" "$base" "$seed_ref" >"$temp/seed.bundle"
  test "$(git bundle list-heads "$temp/seed.bundle" "$seed_ref" | cut -d ' ' -f 1)" = "$base"
  git_safe init -q --bare "$temp/repository"
  git_safe --git-dir="$temp/repository" fetch -q --no-tags "$temp/seed.bundle" "$seed_ref"
  git_safe --git-dir="$temp/repository" cat-file -e "$base^{commit}"
  git_safe --git-dir="$temp/repository" update-ref refs/heads/accepted "$base"
  mv "$temp/repository" "$mirror"
fi
base=$(git_safe --git-dir="$mirror" rev-parse --verify refs/heads/accepted)
sudo -n install -d -m 0711 -o "$(id -u)" -g "$(id -g)" /var/lib/openbot-drafts
install -d -m 0711 "$draft"
if [ -e "$checkout" ]; then sudo -n rm -rf -- "$checkout"; fi
if ! id "$user" >/dev/null 2>&1; then
  sudo -n useradd --system --user-group --no-create-home --home-dir "$checkout" --shell /usr/sbin/nologin "$user"
fi
git_safe clone -q --no-local --no-checkout --branch accepted "$mirror" "$checkout"
git_safe -C "$checkout" checkout -q --detach "$base"
git_safe -C "$checkout" remote remove origin
git_safe -C "$checkout" config user.name OpenBot
git_safe -C "$checkout" config user.email openbot@localhost
for commit in "$deployed" "$previous"; do
  if [ -z "$commit" ]; then continue; fi
  git_safe -C "$checkout" fetch -q --no-tags "$mirror" "refs/openbot/candidates/$commit"
  if ! git_safe -C "$checkout" merge --no-ff --no-edit FETCH_HEAD >/dev/null; then
    test -f "$checkout/.git/MERGE_HEAD"
    break
  fi
done
chmod 700 "$checkout"
sudo -n chown -hR "$user:$user" "$checkout"
printf '%s' "$source" > "$draft/source-revision"
printf '%s' "$base" > "$draft/base-commit.pending"
mv "$draft/base-commit.pending" "$draft/base-commit"
sync
printf 'ready %s\\n' "$base"`;

export const draftGuestEnvironment = `
draft_binding="$1"; shift
runner_user=openbot-project
worktree="$HOME/project"
if [ -n "$draft_binding" ]; then
  draft="/var/lib/openbot-drafts/$draft_binding"
  test -f "$draft/base-commit" && test "$(cat "$draft/source-revision")" = "$(cat "$HOME/.openbot/source-revision")" || exit 125
  runner_user="obd-$(printf '%.24s' "$draft_binding")"
  worktree="$draft/checkout"
fi
`;
