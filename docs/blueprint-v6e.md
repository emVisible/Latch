# Build Blueprint v1.0 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: v6 收尾第二件（CLI migrate / sync 子进程测试）
- Confirm basis: 上一条消息已列明「下一步是 CLI migrate/sync 测试」，用户回复 forge

## 1. Goals & Non-Goals

**Goal**：`latch migrate` 与 `latch sync` 的命令接线被真实子进程断言——flag、退出码、dry-run 不写盘。
目前只有 `shared/` 单元测试，命令本身没人测。

**Non-Goals**
- 不改命令行为（发现缺陷也只修接线层面的退出码）。
- 不补 hook exec / MCP 的测试（已有）。

## 2. Success Criteria

1. `latch migrate` 默认预演：打印计划，`latch.policy.json` 仍在，`latch.json` 不出现。
2. `latch migrate --write`：写出 `latch.json`，删除旧文件；再跑一次报「没有可迁移」。
3. `latch sync` 默认预演不写任何文件；`--write` 按清单安装/移除。
4. 旧脚本（无版本标记）在 dry-run 里显示「将安装」，与上一步修的 sync 行为一致。
5. 坏配置（旧 policy 或 latch.json 不是 JSON）时退出码为 2，不是 1。
6. 159 条既有测试全绿。

## 3. Technical Approach

复用 `tests/cli.test.ts` 的 spawn 方式（绝对 tsx loader + `LATCH_SETTINGS` 隔离）。

**Primary**：测试文件独立 `tests/cli-migrate-sync.test.ts`。
**Fallback**：若子进程启动开销让整套变慢，合并进 cli.test.ts；不改断言。

**Reason**：命令是用户唯一的入口，shared 层绿不等于命令绿。

## 4. Milestones

**M1（唯一）**：两条命令的预演/落盘/重复运行/坏输入都有断言。
Exit criterion：`npm test` 全绿。

## 5. Task List

- [x] S1-T1 `latch migrate` 命令接线 | Acceptance: 预演不写不删；`--write` 写出 `latch.json` 并删旧文件；重复运行报「没有可迁移」；坏旧文件退出 2 | Verify: tests/cli-migrate-sync.test.ts | M1
- [x] S1-T2 `latch sync` 命令接线 | Acceptance: dry-run 不创建 `.claude`；声明 claude 后 dry-run 显示将安装；`--write` 落盘；改 false 后移除；旧脚本 dry-run 显示将安装 | Verify: tests/cli-migrate-sync.test.ts | M1

## 6. Acceptance Criteria

- 每条验收带 Verify 指针。
- 退出码一致性：配置错误统一为 2（当前 migrate/sync 会落到 1）。

## 7. Risks & Assumptions

- 接线修复可能影响其它命令的退出码：`ConfigError` 统一按 2 处理，与「缺清单/旧格式」一致。

## 8. Change Log

- v1.0 2026-12-11 初稿：v6 收尾第二件，两条任务。
