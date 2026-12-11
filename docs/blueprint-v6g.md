# Build Blueprint v1.1 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: docs/v6-roadmap.md 阶段 D（守得住，二选一）

## 1. Goals & Non-Goals

**选题：CI 守门。** 受管启动（`serve start`）本轮不做。

**Goal**：门禁从「愿意跑才生效」变成「推送就生效」，并让 Latch 仓库自己第一次进 CI。

**Why CI over serve start**
- 门禁的价值取决于它是否必然发生。本地 hook 可以被绕过（opencode 的阻断语义至今未验证）；
  CI 不能。
- CI 复用已有的 `check` / `route --json` / 稳定退出码，不引入进程模型。
- `serve start` 要接管用户的启动习惯，还会把之前否掉的端口注册表问题带回来；需求也还没被数据证明。
- 顺带补上 Latch 仓库自己的 CI 空白（测试、typecheck、安装冒烟目前全靠人手跑）。

**Non-Goals**
- 不做托管 CI、不做云服务、不发 GitHub Action 到 Marketplace。
- 不改路由语义；不改退出码含义。
- 不做 `serve start`。

## 2. Success Criteria

1. `latch check <route> --json` 输出单个可解析对象，字段与退出码一致。
2. `scripts/ci.sh` 一条命令跑 typecheck + 测试；`--smoke` 追加安装冒烟。
3. `.github/workflows/ci.yml` 在 push/PR 上调用 `scripts/ci.sh --smoke`。
4. README 有「在 CI 里用 Latch」段：自己的 CI 与目标仓库的 CI 分开写。
5. 161 条既有测试全绿；工作流 YAML 可被解析且步骤引用真实脚本。

## 3. Technical Approach

**Primary**：
- `cmdCheck` 增加 `--json`，输出 `{ ok, route, issues, linkmapWritten }`（不回传整张 masks，避免日志爆炸）。
- `scripts/ci.sh` 是唯一入口，本地与 CI 都调它，避免两套命令漂移。
- 工作流只做 checkout + setup-node + `scripts/ci.sh --smoke`。

**Fallback**：若 GitHub Actions 的 macOS runner 上全局安装 tarball 不稳定，smoke 改为只在 tag 发布时跑，
PR 只跑 typecheck + test。

**Reason**：CI 的失败必须能复现到本地一条命令；脚本是那条命令。

## 4. Milestones

**M1（唯一）**：CI 入口与工作流都成立，且本地一条命令能复现 CI 结果。
Exit criterion：`bash scripts/ci.sh` 退出 0；工作流 YAML 通过结构测试；`npm test` 全绿。

## 5. Task List

- [x] S1-T1 `latch check --json` | Acceptance: 输出可 `JSON.parse`；`ok` 与退出码一致（通过 0 / 失败 2）；不含 `masks` 整表 | Verify: tests/cli-ci.test.ts | M1
- [x] S1-T2 `scripts/ci.sh` | Acceptance: 默认跑 typecheck + 测试；`--smoke` 追加 `scripts/smoke-install.sh`；任一步失败即非零退出 | Verify: scripts/ci.sh | M1
- [x] S1-T3 GitHub 工作流 | Acceptance: `.github/workflows/ci.yml` 在 push 与 pull_request 触发；步骤调用 `scripts/ci.sh --smoke`；用 `yaml` 依赖解析后断言这两点 | Verify: tests/cli-ci.test.ts | M1
- [x] S1-T4 文档 | Acceptance: README 有「在 CI 里用 Latch」段，含目标仓库的最小 workflow 片段与退出码表；`scripts/check-docs.sh` 仍通过 | Verify: scripts/check-docs.sh | M1

## 6. Acceptance Criteria

- 每条验收带 Verify 指针。
- 无回归：161 条测试全绿；`latch doctor` 无阻塞。
- 不新增运行时依赖（`yaml` 已在 dependencies）。

## 7. Risks & Assumptions

- **runner 选 Linux**：smoke 走的是 init/status/doctor/daily/mcp/hook，不碰 `lsof`（`listen` 才碰），
  Ubuntu 足够，成本比 macOS 低一个量级。
- **工作流测试只验证结构**：不会真的触发 GitHub。真实运行结果以第一次 push 为准，README 会写明。
- **`--json` 字段是契约**：一旦发布，改名要按弃用流程走；本轮只加不减。

## 8. Change Log

- v1.0 2026-12-11 初稿：D 选题 CI，四条任务。
- v1.1 2026-12-11 L2 T3：runner 从 macOS 改为 ubuntu-latest。smoke 不依赖 `lsof`，Linux 可跑且成本低一个量级。
- v1.1 2026-12-11 L1 T1：`--json` 模式不再写 linkmap（CI 只读查询不该改入库产物）。
- v1.1 2026-12-11 Review：验收写了「ok 与退出码一致（失败 2）」但只测了通过分支；未知路由原先打栈退出 1。
  改为 JSON `ok:false` + `issues[0].code=unreadable` + 退出 2，并补测。CI 测试加环境隔离。
