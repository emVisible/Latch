#!/usr/bin/env bash
# Keeps the docs tree from rotting: every document must be in the index, and no
# file outside docs/archive/ may still point at the old flat paths.
set -euo pipefail

root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

fail=0
say() { printf '%s\n' "$*"; }

say "文档索引与链接检查"

if [ ! -f docs/README.md ]; then
  say "FAIL: 缺少 docs/README.md"
  exit 1
fi

# 1) Every .md under docs/ (except the index) and docs/archive/ appears in the index.
missing=0
while IFS= read -r file; do
  rel="${file#docs/}"
  [ "$rel" = "README.md" ] && continue
  if ! grep -qF "($rel)" docs/README.md; then
    say "FAIL: 未进索引：docs/$rel"
    missing=1
  fi
done < <(find docs -name '*.md' | sort)
[ "$missing" -eq 0 ] && say "ok  索引覆盖全部文档" || fail=1

# 2) Archived documents must not be referenced by their old flat path.
stale=0
for name in v1-research-plan v1-route v2-loop v3-direction; do
  hits="$(grep -rn --include='*.md' "docs/${name}\.md" README.md PLAN.md AGENTS.md docs 2>/dev/null \
    | grep -v '^docs/archive/' \
    | grep -v '^docs/blueprint-v6f\.md:' || true)"
  if [ -n "$hits" ]; then
    say "FAIL: 旧路径仍被引用 docs/${name}.md"
    printf '%s\n' "$hits"
    stale=1
  fi
done
[ "$stale" -eq 0 ] && say "ok  归档文档没有旧路径引用" || fail=1

if [ "$fail" -ne 0 ]; then
  say "结论：需要处理"
  exit 1
fi
say "结论：通过"
