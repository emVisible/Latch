# Build Blueprint v1.1 | Status: confirmed
- Date: 2026-12-11
- Branch: main
- Linked requirement: docs/v6-roadmap.md 阶段 C 剩余（更多 hook 提供方）

## 1. Goals & Non-Goals

**Goal**：让没有 Claude/Cursor 专用协议的工具（opencode 等）也能接上门禁。做法是先给一个与客户端无关的
`latch hook exec --stdin`，再为 opencode 生成一个薄适配器。

**Non-Goals**
- **不做 codex**：本机没有安装，无法验证行为。规则是“验收必须有断言它的测试或脚本”，做不到就不写。
- 不改 claude/cursor 现有 hook 脚本（它们已能工作）。
- 不做守护进程、不做网络传输。

## 2. Success Criteria

1. `latch hook exec --stdin` 读一个 JSON 事件，跑路由，输出 `{allow, exitCode, next, log}`；
   放行退出 0，拦住退出 2，配置错误退出 2 且 `allow:false`。
2. 事件里的 `repo` 走与 MCP 相同的白名单：当前工作区或已登记仓库。
3. `latch.json` 的 `hooks.opencode: true` 能让 `latch sync --write` 生成 `.opencode/plugins/latch/index.ts`，
   设为 `false` 时删除。
4. 生成的插件不 import 任何包，只调用 `latch hook exec --stdin`。
5. tarball 安装后 `latch hook exec` 可用（smoke 覆盖）。
6. 既有 155 条测试全绿。

## 3. Technical Approach

**Primary**：通用 stdin 协议 + 生成一个纯对象插件。

事件形状（我们自己定义，写进 README）：

```json
{ "tool": "bash", "command": "git commit -m x", "repo": "/path/to/repo", "window": "worktree" }
```

`hook exec` 只关心 `repo` / `window` / `route`；`tool`/`command` 仅回显，便于日志对照。
**默认路由是 `change-discipline`**，不是 `daily`：没有任务单时 daily 必然阻断，拿它当 pre-tool 门禁会让
每一次工具调用都失败。需要更严的仓库可以传 `route: "daily"`。

opencode 插件（V2）：

```ts
export default {
  id: "latch",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", (event) => { /* run latch hook exec */ })
  },
}
```

**Fallback**：若 opencode 的 `execute.before` 不支持抛错阻断，则改用 `execute.after` 记录违规并在
`session.prompt` 前阻断下一步；两者都不可行时，只保留通用 `hook exec` 并在文档里说明。

**Reason**：客户端协议各自演化，把判断留在 Latch 一侧（一个 stdin 接口）比维护 N 个适配器稳。
opencode 的适配器只做转发，不含任何判断逻辑。

## 4. Milestones

**M1（唯一）**：通用接口可用、opencode 插件可生成、安装形态可用。
Exit criterion：`npm test`、`bash scripts/smoke-install.sh`、`latch doctor` 皆绿。

## 5. Task List

- [x] S1-T1 `latch hook exec --stdin` | Acceptance: 干净仓库放行退出 0；diff 含 `useEffect` 时退出 2 且 `allow:false`；坏 JSON 退出 2；输出恒为单个 JSON 对象 | Verify: tests/hook-exec.test.ts | M1
- [x] S1-T2 事件 repo 白名单 | Acceptance: 当前工作区通过；已登记 target 通过；`/tmp` 被拒绝且 `allow:false`；提示含 `latch init` 或「未登记」 | Verify: tests/hook-exec.test.ts | M1
- [x] S1-T3 opencode 适配器 | Acceptance: `hooks.opencode=true` + `sync --write` 生成 `.opencode/plugins/latch/index.ts`；文件无 import、含 `latch hook exec --stdin`；改回 false 后 sync 删除；`doctor` 认这个 provider | Verify: tests/hook-opencode.test.ts | M1
- [x] S1-T4 打包与文档 | Acceptance: smoke 在安装后的 prefix 里跑一次 `hook exec`（干净仓库退出 0）；README 给事件样例与 opencode 插件说明 | Verify: scripts/smoke-install.sh | M1

## 6. Acceptance Criteria

- 每条验收都带 `Verify:` 指针；没有指针的不算写完（仓库约定）。
- 无回归：155 条测试全绿；`latch doctor` 无阻塞。
- 不新增运行时依赖。

## 7. Risks & Assumptions

- **opencode 的阻断语义未验证**：文档只写了 `execute.before` 可以“检查或替换输入”，没写抛错是否终止工具。
  因此验收只到“生成正确的插件、它调用的命令可用”，不声称“真实 opencode 会被拦住”。这一条需要人工跑一次
  opencode 才能确认，写进 README 的“未验证”小节。
- **插件目录位置**：按 V2 文档用 `.opencode/plugins/latch/index.ts`（本地目录自动加载）。
- **仓库白名单**：与 MCP 共用同一套判断，避免两处规则漂移。

## 8. Change Log

- v1.0 2026-12-11 初稿：C 剩余，四条任务；codex 因无法验证被排除。
- v1.1 2026-12-11 L2 首条任务：默认路由从 daily 改为 change-discipline。
- v1.1 2026-12-11 Review：`--route` 与坏事件同时出现时会先崩在 JSON.parse → 改为解析后再套用覆盖；
  S1-T3 要求「doctor 认这个 provider」但测试只断言了 status → 补 doctor 断言。实测 daily 在没有任务单时必阻断，
  当 pre-tool 门禁会拦住所有工具调用；同时把验收里的「未声明写入」改成「违纪 diff」。
