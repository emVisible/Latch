# Build Blueprint v1.0 | Status: done
- Date: 2026-12-10
- Branch: main
- Linked requirement: docs/v6-roadmap.md 阶段 A（收尾 v5，命令面稳定）

## 1. Goals & Non-Goals

**Goal**：把 v5 留下的命令面不一致收干净，让「每个命令都能被问、被脚本调用、被 agent 正确称呼」。
这是 v6 阶段 A，也是 B（可安装）的前置：命令面不稳，打包只会把问题分发出去。

**Non-Goals**
- 不改路由语义、不改原子、不改时间线。
- 不做 MCP、不做 `serve start`、不做 CI 流程（阶段 C/D）。
- 不新增命令，只补齐现有命令的入口与别名说明。`latch run` 已被域调试占用，不挪。

## 2. Success Criteria

1. 每个入口命令 `latch <cmd> --help` 退出 0，第一行含 `用法：latch <cmd>`。
2. 每个只读命令 `--json` 输出可被 `JSON.parse` 解析为对象。
3. `--target` 不再一义多用：仓库用 `--repo`，会话用 `--app`，旧写法保留为别名。
4. task intent 命中不了地图时，`latch prove` 能按 `--at` / evidence 定位，不再直接 miss。
5. `latch doctor` 报出「hook 声明 vs 实装」的不一致，并校验仓库地图。
6. `npm test` 全绿；新增测试覆盖 1–5；`latch doctor` 在 Latch 自身上无阻塞。

## 3. Technical Approach

**Primary**：在 `cli/run.ts` 建一张 `COMMANDS` 表（名称 → 一行用法 → 该命令的 flag 列表），
`--help` 与 `help all` 都从这张表渲染，避免两处维护。JSON 输出走已有的 `output(JSON.stringify(...))` 惯例。
`--app` / `--repo` 是新增别名，旧 `--target` 继续可用。

**Fallback**：若表驱动渲染导致 `help all` 排版退化，保留现有人写长表，`--help` 单独读表。
判定标准：`help all` 输出行数不减少、不出现重复段落。

**Reason**：命令面是 agent 的接口，单一来源比短期的排版好看更重要。

## 4. Milestones

**M1（唯一）**：六条成功标准全部可验证，测试与 doctor 通过。
Exit criterion：`npm run typecheck && npm test && latch doctor` 三者皆绿。

## 5. Task List

- [x] S1-T1 每个命令支持 `--help` | Acceptance: 对 31 个入口逐个执行 `--help`，退出 0 且首行含 `用法：latch <cmd>`；`help all` 仍打印完整长表 | M1
- [x] S1-T2 只读命令补齐 `--json` | Acceptance: `next status listen timeline atoms explain doctor projected what-if summary` 逐个 `--json` 输出可被 JSON.parse 解析为对象 | M1
- [x] S1-T3 `--target` 三义收口 | Acceptance: `session open --app desk` 与 `hooks install --repo <id>` 可用；旧 `--target` 两种用法仍通过测试；`latch help` 写出新名 | M1
- [x] S1-T4 `prove` 在地图未命中时按 `--at`/evidence 定位 | Acceptance: task intent 不匹配任何别名、`--at docs/x` 等于某条目 location 时，`prove` 退出 0 并写入 session step；两者都找不到时仍退出 2 且提示清楚 | M1
- [x] S1-T5 `doctor` 对账 hook 声明与地图 | Acceptance: 声明 `hooks.claude=true` 但无文件时，doctor 输出包含「声明 claude，未安装」；`.latch/map.json` 结构非法时输出具体字段问题 | M1

## 6. Acceptance Criteria

- 成功标准 1–5 各有至少一条自动化测试，测试名引用 S1-Tn。
- 无回归：现有 146 条测试全部通过。
- 真实仓库端到端：在 `/tmp` 新建仓库跑 `init → --help → --json → prove 回退 → doctor`，命令全部退出 0 或有明确退出码。

## 7. Risks & Assumptions

- **帮助文案漂移**：表驱动若与实际 flag 不一致，会误导 agent。缓解：T1 的测试按表逐条执行，而不是只比对字符串。
- **JSON 结构临时拼装**：doctor 目前是人读文本。若结构化成本过高，退化为 `{"ok":bool,"lines":[...]}`，不伪造字段。
- **别名期**：`--target` 不删，只加新名。删除留到 v7，届时按 deprecation 流程走。

## 8. Change Log

- v1.0 2026-12-10 初稿：v6 阶段 A，五条任务。
- v1.0 2026-12-10 确认：人类连续两次「forge」，视为 C1 通过，开始执行。
- v1.0 2026-12-10 L1 S1-T2：`next --json` 改为纯 JSON（原来夹一行「下一步：」），两行协议只留给 `bot next`。
- v1.0 2026-12-11 Review：`help all` 仍写旧名 `--target`（S1-T3 验收项）→ 改为 `--app`/`--repo`；子命令帮助条目此前不可达 → `map add --help` 现在解析到自身。
