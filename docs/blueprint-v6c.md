# Build Blueprint v1.0 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: docs/v6-roadmap.md 阶段 C（agent 接入）

## 1. Goals & Non-Goals

**Goal**：让 agent 通过 MCP 直接问 Latch「下一步是什么」「跑一下这条路由」「为什么被拦」，
不必解析 CLI 的 stdout，也不必记命令参数。

**Non-Goals**
- 不改 CLI 语义，不把 MCP 做成第二套逻辑：所有工具调用复用现有 `shared/` 函数。
- 不做远程传输（SSE/HTTP），只做 stdio。MCP 服务器随 agent 进程起停。
- 不加新的 hook 提供方（那是 C 的后半段，单独一轮）。

## 2. Success Criteria

1. `latch mcp` 在 stdio 上完成 `initialize → notifications/initialized → tools/list` 握手，
   客户端拿到的工具清单含 `next / status / check / explain / run`。
2. `tools/call` 调 `next` 返回结构化 JSON；`run` 的退出码与 CLI 一致；配置错误映射为
   `isError: true` 且消息可读。
3. `repo` 参数只能指向当前工作区或已登记仓库；任意路径被拒绝。
4. 服务器 stdout 只有 JSON-RPC 行，没有一行杂音（日志一律走 stderr）。
5. tarball 安装后 `latch mcp` 可用；`scripts/smoke-install.sh` 里加一次真实握手。
6. 153 条既有测试全绿。

## 3. Technical Approach

**Primary：手写最小 MCP stdio 服务器，零新依赖。**
协议面只需要 `initialize` / `notifications/initialized` / `tools/list` / `tools/call` / `ping`，
换行分隔的 JSON-RPC 2.0，约 200 行。工具定义用 JSON Schema 手写。

**Fallback：官方 `@modelcontextprotocol/sdk`。** 若真实客户端拒绝我们的实现（协议版本、
capabilities 形状不符），换 SDK，工具层不动。

**Reason**：实测 SDK 1.32.2 解包 **4.5 MB、16 个依赖**（express、cors、hono、jose、ajv…），
而 Latch 整个 tarball 只有 389 kB。为 5 个只读工具引入一个 Web 服务栈不划算，且它与
「不加守护进程」的产品立场相反。

## 4. Milestones

**M1（唯一）**：协议握手与五个工具在真实子进程里可用，包安装后仍可用。
Exit criterion：`npm test`、`bash scripts/smoke-install.sh`、`latch doctor` 皆绿。

## 5. Task List

- [x] S1-T1 MCP 协议骨架 | Acceptance: 子进程发 `initialize` 得到 `protocolVersion/capabilities/serverInfo`；`tools/list` 返回 5 个带 `inputSchema` 的工具；未知方法返回 JSON-RPC `-32601` | M1
- [x] S1-T2 五个工具接现有实现 | Acceptance: `next/status/check/explain/run` 各自返回 JSON 文本；`run` 的 `isError` 与 CLI 退出码一致（0 为 false）；非仓库目录返回 `isError:true` 且含 `latch init` | M1
- [x] S1-T3 repo 参数白名单 | Acceptance: 传当前工作区通过；传已登记 target 通过；传 `/tmp` 等未登记路径被拒绝并说明原因 | M1
- [x] S1-T4 协议级测试 | Acceptance: 测试用 `spawn` 起 `latch mcp`，完成握手后依次调用 `next`、`check`、未知工具；逐行校验 stdout 全是合法 JSON | M1
- [x] S1-T5 打包与文档 | Acceptance: smoke 脚本对安装后的 `latch mcp` 完成一次握手；README 给出 opencode / claude / cursor 的 `mcpServers` 配置片段 | M1

## 6. Acceptance Criteria

- 成功标准 1–6 均有可执行证据；协议测试不 mock，直接跑子进程。
- 无回归：153 条测试全绿；`latch doctor` 无阻塞。
- 不新增运行时依赖；`package.json` 的 `dependencies` 保持原样。

## 7. Risks & Assumptions

- **stdout 污染是最大风险**：现有 CLI 到处 `process.stdout.write`。MCP 路径只能写协议行，
  任何一行日志都会破坏 framing。缓解：协议测试逐行解析 stdout，杂音即失败。
- **协议版本漂移**：客户端可能要求 `2025-06-18` 之外的版本。策略：回显客户端请求的
  `protocolVersion`（我们只用四个方法，跨版本稳定），并在测试里覆盖一个未知版本。
- **`run` 会写回执**：五个工具里只有它产生副作用，且会取租约。人工正在跑同一条路由时
  返回 `isError`（租约冲突），不重试。
- **假设**：MCP 客户端以工作区为 cwd 启动服务器，所以「当前工作区」无需登记即可用。
  若客户端不这样起，用户需先 `latch use`。

## 8. Change Log

- v1.0 2026-12-11 初稿：v6 阶段 C 第一片，五条任务。
- v1.0 2026-12-11 确认：人类「forge」，C1 通过。
- v1.0 2026-12-11 L1 S1-T2：MCP 的 `check` 改为不写 linkmap（CLI 仍写）。一个查询不该改产物。
- v1.0 2026-12-11 Review：`status` 的载荷在 CLI 与 MCP 各写一遍 → 抽到 `shared/status.ts`；
  S1-T2 验收里「未初始化仓库要提示 latch init」缺证据 → 补测。
