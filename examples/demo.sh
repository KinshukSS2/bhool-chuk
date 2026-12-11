#!/usr/bin/env bash
# A 30-second tour: a full-stack repo where someone adds an order status on the
# backend and forgets the frontend and the docs. lockstep stops the commit.
#
#   bash examples/demo.sh            # run it
#   bash examples/demo.sh --keep     # keep the demo repo around to poke at
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lockstep() { node "$HERE/bin/lockstep.js" "$@"; }
DIR="$(mktemp -d "${TMPDIR:-/tmp}/lockstep-demo-XXXXXX")"
[ "${1:-}" = "--keep" ] || trap 'rm -rf "$DIR"' EXIT
cd "$DIR"

say() { printf '\n\033[2m# %s\033[0m\n' "$*"; }
run() { printf '\033[1;35m$\033[0m %s\n' "$*"; eval "$@"; }

bash "$HERE/examples/setup-demo-repo.sh" "$DIR"


say "Add a 'refunded' status on the backend... and nothing else."
sed -i.bak 's/    SHIPPED = "shipped"/    SHIPPED = "shipped"\n    REFUNDED = "refunded"/' server/models/order.py && rm -f server/models/order.py.bak
echo "# refunds endpoint" >> server/api.py
run git add -A
run git commit -m "'Add refunded orders'" || true

say "lockstep blocked it. Ask what else moves with the model:"
run lockstep related server/models/order.py --no-history
