#!/bin/sh
# Deletes this sandbox's Neon branch with the neonctl CLI. A branch that is
# already gone counts as deleted, so this step can always finish.
set -eu

if [ -z "${BRANCH_ID:-}" ]; then
  echo "No branch was created for this sandbox; nothing to delete"
  exit 0
fi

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
# See create-branch-neonctl.sh to skip this install.
npm install --global --silent --no-fund --no-audit neonctl@9.5.1
T1=$(now)

cli() { neonctl "$@" --project-id "$NEON_PROJECT_ID" --no-analytics --no-color; }

# Deleting a branch fails if other branches were created from it: delete those
# first.
if ! OUT=$(cli branches delete "$BRANCH_ID" 2>&1); then
  if cli branches get "$BRANCH_ID" >/dev/null 2>&1; then
    echo "$OUT" >&2
    exit 1
  fi
  echo "Branch $BRANCH_ID no longer exists; nothing to delete"
else
  echo "Deleted branch $BRANCH_ID"
fi
timing deletebranch
