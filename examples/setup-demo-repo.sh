#!/usr/bin/env bash
# Build the demo repository used by examples/demo.sh and scripts/render-video.js.
#   bash examples/setup-demo-repo.sh <empty-dir>
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$1"

git init -q -b main
git config user.email demo@example.com
git config user.name Demo
git config commit.gpgsign false

mkdir -p server/models web/src docs
cat > server/models/order.py <<'EOF'
from enum import Enum

class OrderStatus(str, Enum):
    # lockstep:begin order-status
    PENDING = "pending"
    PAID = "paid"
    SHIPPED = "shipped"
    # lockstep:end order-status
EOF
cat > web/src/order.ts <<'EOF'
// lockstep:begin order-status
export type OrderStatus = 'pending' | 'paid' | 'shipped';
// lockstep:end order-status

export const label: Record<OrderStatus, string> = {
  // lockstep:begin order-status
  pending: 'Waiting for payment',
  paid: 'Paid',
  shipped: 'On its way',
  // lockstep:end order-status
};
EOF
cat > docs/orders.md <<'EOF'
# Orders

<!-- lockstep:begin order-status -->
| Status  | Meaning                    |
| ------- | -------------------------- |
| pending | created, not paid yet      |
| paid    | payment captured           |
| shipped | handed to the carrier      |
<!-- lockstep:end order-status -->
EOF
cat > server/api.py <<'EOF'
def routes(): ...
EOF
cat > web/src/client.ts <<'EOF'
export const client = {};
EOF
git add -A && git commit -qm "Initial commit"
# A little history: the API and its client always ship together.
for v in 1 2 3 4 5 6; do
  echo "# v$v" >> server/api.py; echo "// v$v" >> web/src/client.ts
  git commit -qam "API v$v"
done

node "$HERE/bin/lockstep.js" hook install >/dev/null
