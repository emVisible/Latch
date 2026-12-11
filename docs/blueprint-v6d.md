# Build Blueprint v1.0 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: v6 收尾第一件（doctor 检测 hook 内容过期）
- Confirm basis: 上一条消息已列明范围，用户回复「一步步来，forge」

## 1. Goals & Non-Goals

**Goal**：doctor 能看出「hook 文件在，但内容是旧版本」，并给出修复命令。文件存在不等于门禁生效。

**Non-Goals**
- 不做自动修复（doctor 只报告）。
- 不改 hook 的运行逻辑。
- 这轮只做这一件；CLI 测试补齐、文档归档各开一轮。

## 2. Success Criteria

1. 生成的 hook 脚本与 opencode 插件带版本标记 `latch-hook-version: 2`。
2. doctor 对版本不符或没有标记的已安装 hook 报 `!!`，并提示 `latch sync --write`。
3. 刚同步过的 hook 不报过期。
4. 158 条既有测试全绿。

## 3. Technical Approach

生成器在文件头写一行版本标记（shell 用 `#`，TS 用 `//`），doctor 读回比较。

**Primary**：单一常量 `HOOK_TEMPLATE_VERSION`，生成与检查同源。
**Fallback**：若解析标记失败（文件被改坏），按过期处理并报「无法读取版本」，不崩。

**Reason**：比对比整段脚本更稳——脚本内嵌 route/window，doctor 不知道当时用的哪个；
版本标记是唯一不会随参数变化的信号。

## 4. Milestones

**M1（唯一）**：doctor 能区分「已安装且当前」与「已安装但过期」。
Exit criterion：`npm test`、`latch doctor` 皆绿。

## 5. Task List

- [x] S1-T1 hook 版本标记与 doctor 检测 | Acceptance: 新生成的 4 类 hook 都带 `latch-hook-version: 2`；把 claude 脚本换成旧内容（无标记、调 tsx）后 doctor 输出 `!!` 且含 `latch sync --write`；重新 sync 后恢复 `ok` | Verify: tests/hook-stale.test.ts | M1

## 6. Acceptance Criteria

- 验收带 Verify 指针。
- 无回归：158 条测试全绿；`latch doctor` 在 Latch 自身上无阻塞。

## 7. Risks & Assumptions

- **旧脚本没有标记**：按过期处理是刻意的——无法证明它是新版，就不说它是好的。
- **标记行可能被用户删掉**：删掉即报过期，修复方式仍是 `sync`。

## 8. Change Log

- v1.0 2026-12-11 初稿：v6 收尾第一件，一条任务。
- v1.0 2026-12-11 实现中修正：`sync` 原来按「文件存在」判已完成，导致 doctor 提示的 `sync --write` 修不好过期脚本；
  改为按版本标记判断，过期即重装。
