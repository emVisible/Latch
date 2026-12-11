# Build Blueprint v1.0 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: v6 收尾第三件（文档归档与索引）
- Confirm basis: 上一条消息列明「文档归档 + 索引」，用户回复 forge

## 1. Goals & Non-Goals

**Goal**：`docs/` 里「现行」与「历史」分开，有一个索引入口，且链接不会悄悄烂掉。

**Non-Goals**
- 不改任何文档正文内容（除路径与索引）。
- 不归档 `blueprint-*`（本轮执行记录，仍现行）、`v4-branching`、`v5-manifest`、`v6-roadmap`（都还在描述现行系统）。

## 2. Success Criteria

1. `v1-research-plan` / `v1-route` / `v2-loop` / `v3-direction` 移到 `docs/archive/`。
2. `docs/README.md` 索引列出 `docs/` 与 `docs/archive/` 的全部文档，一句话说明各自地位。
3. `README.md` 与 `PLAN.md` 里不再有指向旧路径的链接。
4. 检查脚本可执行通过：索引覆盖所有文档、归档文件没有被外部按旧路径引用。
5. 161 条测试不受影响。

## 3. Technical Approach

`git mv` 保留历史；索引手写；校验用 `scripts/check-docs.sh`（纯 grep/find，无依赖）。

**Primary**：方案文档 → `docs/archive/`；README 顶部只指向 `docs/README.md`。
**Fallback**：若脚本在别的 shell 上不稳定，退化为只检查「旧路径未被引用」一条。

**Reason**：文档腐烂的主要形式是断链，而不是内容过时；先让断链可检测。

## 4. Milestones

**M1（唯一）**：归档、索引、链接检查三件事一起成立。
Exit criterion：`bash scripts/check-docs.sh` 退出 0，`npm test` 全绿。

## 5. Task List

- [x] S1-T1 归档与索引 | Acceptance: 四个历史文档在 `docs/archive/`；`docs/README.md` 覆盖全部文档；全仓无 `docs/v1-`/`v2-`/`v3-` 旧路径引用；`check-docs.sh` 通过 | Verify: scripts/check-docs.sh | M1

## 6. Acceptance Criteria

- 验收带 Verify 指针（脚本）。
- 不改文档正文语义。

## 7. Risks & Assumptions

- `git mv` 后历史仍可追溯；不复制。
- 未来新增文档若忘记写进索引，脚本会失败——这是有意的。

## 8. Change Log

- v1.0 2026-12-11 初稿：v6 收尾第三件，一条任务。
