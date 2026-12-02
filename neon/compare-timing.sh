#!/bin/sh
# Compares the two neon-branch implementations, using the timing line that
# every create step prints:
#
#   neon-branch timing: implementation=neon-api step=createbranch total=5.6s install=0.0s neon=5.6s
#
# It reads that line from each sandbox's create step, shows one row per
# sandbox, then the median per implementation and, when sandboxes of both are
# present, how much faster the Neon API implementation was.
#
# Usage: ./compare-timing.sh [<sandbox> ...]
#   Without arguments, it reads every sandbox that uses a neon-branch plugin.
#   Step logs exist while the sandbox does, so run it before deleting them.
# Needs: the signadot CLI (logged in), jq and awk.
set -eu

if [ $# -gt 0 ]; then
  SANDBOXES="$*"
else
  SANDBOXES=$(signadot sandbox list -o json | jq -r '.[] |
    select(any(.spec.resources[]?; .plugin | startswith("neon-branch"))) | .name')
fi

ROWS=$(for sb in $SANDBOXES; do
  for res in $(signadot sandbox get "$sb" -o json | jq -r '.spec.resources[]? |
      select(.plugin | startswith("neon-branch")) | .name'); do
    signadot logs --sandbox "$sb" --resource "$res" --step createbranch -c main 2>/dev/null |
      grep '^neon-branch timing:' | tail -1 | sed "s|^|$sb $res |"
  done
done)

[ -n "$ROWS" ] || { echo "No neon-branch timing found in: ${SANDBOXES:-no sandboxes}" >&2; exit 1; }

echo "$ROWS" | awk '
  function val(s) { sub(/^[a-z]+=/, "", s); sub(/s$/, "", s); return s }
  BEGIN { printf "%-28s %-12s %-15s %8s %8s %8s\n", "SANDBOX", "RESOURCE", "IMPLEMENTATION", "TOTAL", "INSTALL", "NEON" }
  {
    impl = val($5); total = val($7)
    printf "%-28s %-12s %-15s %7.1fs %7.1fs %7.1fs\n", $1, $2, impl, total, val($8), val($9)
    n[impl]++; t[impl, n[impl]] = total
  }
  END {
    print ""
    for (impl in n) {
      # Insertion sort, for the median: macOS and busybox awk have no asort.
      for (i = 2; i <= n[impl]; i++)
        for (j = i; j > 1 && t[impl, j - 1] > t[impl, j]; j--) {
          x = t[impl, j]; t[impl, j] = t[impl, j - 1]; t[impl, j - 1] = x
        }
      m = n[impl] % 2 ? t[impl, (n[impl] + 1) / 2] : (t[impl, n[impl] / 2] + t[impl, n[impl] / 2 + 1]) / 2
      med[impl] = m
      printf "%-9s median create step %5.1fs over %d run(s)\n", impl ":", m, n[impl]
    }
    if (("neon-api" in med) && ("neonctl" in med) && med["neon-api"] > 0)
      printf "\nThe Neon API implementation was %.1fx faster: %.1fs less per sandbox.\n",
        med["neonctl"] / med["neon-api"], med["neonctl"] - med["neon-api"]
  }'
