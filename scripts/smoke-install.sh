#!/usr/bin/env bash
# Install the packed tarball into a throwaway prefix and prove a real tool runs.
#
# This is the only check that answers "can someone else use this". It never
# touches the caller's global prefix or machine config.
set -euo pipefail

root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

say() { printf '%s\n' "$*"; }

cd "$root"
say "1/9 构建"
npm run build >/dev/null

say "2/9 打包"
npm pack --silent --pack-destination "$tmp" >/dev/null
tgz="$(find "$tmp" -maxdepth 1 -name 'latch-*.tgz' -print -quit)"
[ -n "$tgz" ] || { say "打包失败：没有生成 tarball"; exit 1; }

say "3/9 检查包内容"
actual="$(tar -tzf "$tgz" | sed 's#^package/##' | cut -d/ -f1 | sort -u | tr '\n' ' ')"
expected="README.md bin dist library package.json "
if [ "$actual" != "$expected" ]; then
  say "tarball 顶层内容不符：$actual"
  say "期望：$expected"
  exit 1
fi

say "4/9 安装到临时 prefix"
prefix="$tmp/prefix"
npm install -g --prefix "$prefix" "$tgz" >/dev/null 2>&1
bin="$prefix/bin/latch"
[ -x "$bin" ] || { say "安装后没有可执行的 bin：$bin"; exit 1; }
[ -d "$prefix/lib/node_modules/latch/cli" ] && { say "tarball 里不该有 cli/ 源码"; exit 1; }

say "5/9 运行 --version 与帮助"
export LATCH_CONFIG="$tmp/config.json"
"$bin" --version
"$bin" map add --help >/dev/null

say "6/9 init / status / doctor"
repo="$tmp/repo"
mkdir -p "$repo"
git -C "$repo" init -q
(cd "$repo" && "$bin" init >/dev/null && "$bin" status >/dev/null && "$bin" doctor >/dev/null)

say "7/9 daily 应当拦住并给出下一步"
set +e
(cd "$repo" && "$bin" daily >"$tmp/daily.txt" 2>&1)
code=$?
set -e
if [ "$code" -ne 1 ]; then
  say "daily 退出码应为 1（没有任务单），实际 $code"
  cat "$tmp/daily.txt"
  exit 1
fi
grep -q "下一步" "$tmp/daily.txt" || {
  say "daily 没有给出下一步"
  cat "$tmp/daily.txt"
  exit 1
}

say "8/9 MCP 握手"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | "$bin" mcp >"$tmp/mcp.txt"
grep -q '"name":"latch"' "$tmp/mcp.txt" || { say "MCP 握手没有 serverInfo"; cat "$tmp/mcp.txt"; exit 1; }
grep -q '"tools"' "$tmp/mcp.txt" || { say "MCP tools/list 为空"; cat "$tmp/mcp.txt"; exit 1; }

say "9/9 hook exec 在干净仓库放行"
git -C "$repo" add -A >/dev/null
git -C "$repo" -c user.email=p@l.test -c user.name=p commit -qm init >/dev/null
printf '{"repo":"%s","tool":"bash"}' "$repo" | "$bin" hook exec --stdin >"$tmp/hook.txt"
grep -q '"allow":true' "$tmp/hook.txt" || { say "hook exec 没有放行干净仓库"; cat "$tmp/hook.txt"; exit 1; }

say "smoke ok"
