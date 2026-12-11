# Build Blueprint v1.0 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: docs/v6-roadmap.md 阶段 B（可安装）

## 1. Goals & Non-Goals

**Goal**：换一台机器，`npm i -g ./latch-x.y.z.tgz` 之后，`init / status / doctor / daily` 能完整跑通，不依赖仓库里的 `tsx` 或 TypeScript 源码。

**Non-Goals**
- 不发布到公共 npm，不改 `private: true`，不引入 license 决策。分发形态是 tarball。
- 不做 Homebrew、单文件二进制、自动升级。
- 不改任何命令语义；B 只改「怎么被装上、被谁调用」。

## 2. Success Criteria

1. `bash scripts/smoke-install.sh` 在临时 prefix 里安装 tarball 并跑通 `--version / init / status / doctor`，退出 0。
2. 安装后的 `daily` 能读到清单并发起路由（没有任务单时退出 1 并给下一步，不是崩溃）。
3. tarball 只含运行时需要的：`bin/ dist/ library/ README.md package.json`；不含 `tests/ docs/ web/ cli/ shared/` 源码。
4. 生成的 hook 脚本调用 `$LATCH_ROOT/bin/latch`，不再硬编码 `tsx` 与 `cli/run.ts`。
5. 源码工作流不退化：本机软链的 `latch` 仍然跑 tsx 源码（改完即生效），151 条测试全绿。

## 3. Technical Approach

**Primary**：`bin/latch` 按「有没有源码」分流。

```sh
if [ -f "$root/cli/run.ts" ]; then   # 源码 checkout：tsx + 活源码
  exec node --import "$root/node_modules/tsx/dist/loader.mjs" "$root/cli/run.ts" "$@"
fi
exec node "$root/dist/cli/run.js" "$@"   # tarball：只带 dist
```

「源码在不在」就是安装形态的判据，不需要额外 marker 或环境变量。hooks 改为调用
`"$LATCH_ROOT/bin/latch"`，两种形态同时成立。

**Fallback**：若某个 Node 版本下 `--import` 路径解析异常，保留 `LATCH_USE_SOURCE=1` 强制源码模式。
判定标准：smoke 脚本在干净 prefix 下仍能跑通。

**Reason**：今天实测的失败正是入口硬编码 tsx；把入口收敛到一个可执行文件，比给它加两条分支更少未来分叉。

## 4. Milestones

**M1（唯一）**：tarball 在干净环境跑通，源码工作流与测试不变。
Exit criterion：`bash scripts/smoke-install.sh` 退出 0，且 `npm test` 与 `latch doctor` 皆绿。

## 5. Task List

- [x] S1-T1 入口双形态 | Acceptance: 源码 checkout 下 `bin/latch --version` 走 tsx；把 `cli/` 临时移走后同一个 bin 仍能 `--version`（走 dist）；两种都给出版本 | M1
- [x] S1-T2 打包清单 | Acceptance: `npm pack --dry-run` 只列 `bin dist library README.md package.json`；补 `files` / `engines` / `description`，`prepublishOnly` 跑 typecheck+test+build | M1
- [x] S1-T3 独立安装冒烟 | Acceptance: `scripts/smoke-install.sh` 在 `mktemp` prefix 安装 tarball，依次跑 `--version / init / status / doctor / daily`；daily 退出码 1 且输出含「下一步」；脚本退出 0 | M1
- [x] S1-T4 hooks 与文档 | Acceptance: 生成的 hook 脚本含 `bin/latch` 且不含 `tsx`；README 有「从 tarball 安装」段；`latch doctor` 输出当前安装形态（源码 / 打包） | M1

## 6. Acceptance Criteria

- 成功标准 1–5 各有可执行证据；smoke 脚本本身进仓库，可被 CI 调用。
- 无回归：151 条测试全绿；`latch doctor` 在 Latch 自身上无阻塞。
- 真实证据写入 `docs/v6-roadmap.md` 阶段 B 的落地行。

## 7. Risks & Assumptions

- **实测依据**：
  - `npm install -g --prefix ... ./latch-0.5.0.tgz` 成功，但 `latch --version` 报
    `ERR_MODULE_NOT_FOUND ... tsx/dist/loader.mjs`。入口是唯一阻塞。
  - 当前 tarball 含 122 个文件，`tests/ docs/ web/ shared/ cli/` 全部在内，`files` 必须收口。
  - `node dist/cli/run.js --version` 在任意目录可跑（已验证）。
- **`private: true` 不影响从 tarball 安装**，只挡 `npm publish`。已实测安装成功。
- **hooks 依赖 `bin/latch` 可执行**：npm 会给 `bin` 字段对应文件加可执行位，但 smoke 脚本必须验证，
  不能假设。
- **旧 hook 不会自动升级**：已装 hook 的仓库要 `latch sync --write` 才会换成新脚本；doctor 应能看出。

## 8. Change Log

- v1.0 2026-12-11 初稿：v6 阶段 B，四条任务。
- v1.0 2026-12-11 确认：人类「forge」，C1 通过，开始执行。
- v1.0 2026-12-11 Review：验收 3（包内容）此前只有人工检查 → smoke 加顶层白名单断言；手动 `npm pack` 可能带旧 dist → 加 `prepack` 构建，并把输出重定向以免污染 `--json`。
