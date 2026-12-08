#!/bin/sh
# managed by wikipoke: `wikipoke hooks add` rewrites this file, `wikipoke hooks remove` deletes it.
#
# The wiki's notifier, run by whichever hooks the project chose (after a commit, at the start of an
# agent session). It prints what the code moved past (commits not indexed, pages whose sources
# changed, the citations that moved with them) and nothing when the wiki is current; when it cannot
# find the CLI it says so, or silence would read as current. Coverage is left to `wikipoke check`:
# that backlog is meant to outlive every pass, and a notifier that repeats it is never silent. It never calls a model, never edits anything and never fails:
# writing the wiki stays a person's call, through wikipoke-ingest.
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ -f "$root/{{WIKI}}/.wikipoke-state.json" ] || exit 0   # not seeded yet: nothing to report
cd "$root" || exit 0

if [ -x node_modules/.bin/wikipoke ]; then
  node_modules/.bin/wikipoke check drift 2>/dev/null
elif command -v wikipoke >/dev/null 2>&1; then
  wikipoke check drift 2>/dev/null
elif [ -f src/bin/wikipoke.ts ] && grep -q '"name": "wikipoke"' package.json 2>/dev/null; then
  node src/bin/wikipoke.ts check drift 2>/dev/null   # wikipoke's own repository: run from source
else
  echo "wikipoke: the CLI is not installed here, so the wiki goes unchecked -> npm i -D wikipoke"
fi
exit 0
