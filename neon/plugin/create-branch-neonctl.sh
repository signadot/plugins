#!/bin/sh
# Creates this sandbox's Neon branch with the neonctl CLI and writes its
# connection details to /outputs. neonctl reads the API key from NEON_API_KEY.
set -eu

# Seconds since boot, to time this step: /proc/uptime needs no extra tools.
now() { cut -d' ' -f1 /proc/uptime; }
# Prints how long this step took, in the same format as the Neon API
# implementation, to compare the two with `signadot logs`.
timing() {
  awk -v a="$T0" -v b="$T1" -v c="$(now)" -v step="$1" 'BEGIN {
    printf "neon-branch timing: implementation=neonctl step=%s total=%.1fs install=%.1fs neon=%.1fs\n",
      step, c - a, b - a, c - b }'
}
T0=$(now)
# Installing neonctl takes most of this step's time. To skip it, build a runner
# image with neonctl installed and remove this line.
npm install --global --silent --no-fund --no-audit neonctl@9.5.1
T1=$(now)

cli() { neonctl "$@" --project-id "$NEON_PROJECT_ID" --no-analytics --no-color; }
# Reads a JSON document on stdin and prints the value of the JS expression $1,
# where the document is "d". Node is already in the runner image.
json() {
  node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
    process.stdout.write(String(new Function("d", "return " + process.argv[1])(d) ?? ""))' "$1"
}

[ -n "${NEON_PROJECT_ID:-}" ] || { echo "Missing sandbox param 'project-id'" >&2; exit 1; }
DATABASE="${DATABASE_NAME:-neondb}"
# SIGNADOT_* are set by the Signadot Operator. The routing key is unique to
# this sandbox, so no other sandbox can produce the same branch name.
export NAME="signadot/$SIGNADOT_SANDBOX_NAME/$SIGNADOT_RESOURCE_NAME-$SIGNADOT_SANDBOX_ROUTING_KEY"

# 1. A branch with this name can only be left over from this same sandbox, for
#    example from a delete step that failed. Replace it, so the sandbox always
#    starts from the parent's current data.
STALE=$(cli branches list -o json | json 'd.find((b) => b.name === process.env.NAME)?.id')
if [ -n "$STALE" ]; then
  echo "Replacing leftover branch $NAME ($STALE)"
  cli branches delete "$STALE" >/dev/null
fi

# 2. Create the branch with a read-write compute, from PARENT_BRANCH (a name or
#    ID) or, without one, from the project's default branch.
cli branches create --name "$NAME" ${PARENT_BRANCH:+--parent "$PARENT_BRANCH"} -o json > /tmp/branch.json
BRANCH_ID=$(json 'd.branch.id' < /tmp/branch.json)
echo "Created branch $NAME ($BRANCH_ID) from ${PARENT_BRANCH:-the default branch}"

# Never leave a branch behind for a sandbox whose resource failed.
trap 'echo "Deleting branch $BRANCH_ID after error" >&2; cli branches delete "$BRANCH_ID" >/dev/null || true' EXIT

# 3. Connection strings for the database, as ROLE_NAME or, by default, the role
#    that owns the database. Roles and their passwords are copied from the
#    parent, so only the host differs from the parent's.
ROLE="${ROLE_NAME:-}"
if [ -z "$ROLE" ]; then
  export DATABASE
  ROLE=$(cli databases list --branch "$BRANCH_ID" -o json |
    json 'd.find((db) => db.name === process.env.DATABASE)?.owner_name')
  [ -n "$ROLE" ] || { echo "Database '$DATABASE' not found on the parent branch" >&2; exit 1; }
fi
DIRECT=$(cli connection-string "$BRANCH_ID" --database-name "$DATABASE" --role-name "$ROLE")
POOLED=$(cli connection-string "$BRANCH_ID" --database-name "$DATABASE" --role-name "$ROLE" --pooled)

mkdir -p /outputs
printf %s "$BRANCH_ID" > /outputs/branch-id
printf %s "$NAME" > /outputs/branch-name
node -e 'process.stdout.write(new URL(process.argv[1]).hostname)' "$DIRECT" > /outputs/host
printf %s "$DIRECT" > /outputs/connection-string
printf %s "$POOLED" > /outputs/pooled-connection-string
echo "Branch ready: database $DATABASE, role $ROLE, host $(cat /outputs/host)"
timing createbranch
trap - EXIT
