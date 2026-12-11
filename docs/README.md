# 文档索引

`docs/` 下只放还在描述现行系统的文档；历史方案在 `docs/archive/`。
新增文档必须写进这份索引，`scripts/check-docs.sh` 会检查。

## 现行

| 文档 | 内容 |
| --- | --- |
| [change-discipline.md](change-discipline.md) | 改动纪律：`latch.json` 的开关、四条规则、退出码 |
| [v4-branching.md](v4-branching.md) | 分支时间线：投影、决定、采纳、判定权边界 |
| [v5-manifest.md](v5-manifest.md) | 单一清单 `latch.json` 与本机配置的设计与落地 |
| [v6-roadmap.md](v6-roadmap.md) | v6 方向：可安装、agent 接入、守得住 |

## 执行记录

蓝图的验收都在对应文件里，代码提交按阶段引用。

| 文档 | 内容 |
| --- | --- |
| [blueprint-v6a.md](blueprint-v6a.md) | 命令面收口：`--help`、`--json`、`--app/--repo`、prove 回退 |
| [blueprint-v6b.md](blueprint-v6b.md) | 可安装：入口双形态、tarball、冒烟脚本 |
| [blueprint-v6c.md](blueprint-v6c.md) | MCP 接入：五个工具 |
| [blueprint-v6c2.md](blueprint-v6c2.md) | 客户端无关门禁 `hook exec` 与 opencode 适配 |
| [blueprint-v6d.md](blueprint-v6d.md) | doctor 检测过期 hook |
| [blueprint-v6e.md](blueprint-v6e.md) | migrate / sync 的 CLI 接线 |
| [blueprint-v6f.md](blueprint-v6f.md) | 文档归档与索引 |
| [blueprint-v6g.md](blueprint-v6g.md) | D：CI 守门（`check --json`、ci 脚本、工作流） |

## 历史（docs/archive/）

这些文档记录的是当时的方案，已被后续版本取代。保留是为了追溯「为什么这么设计」，不要当作现行规范。

| 文档 | 状态 |
| --- | --- |
| [v1-research-plan.md](archive/v1-research-plan.md) | v1 调研：三层定位、静态域、S0–S5 阶段表 |
| [v1-route.md](archive/v1-route.md) | v1 路由：原子/分子、编译、回执 |
| [v2-loop.md](archive/v2-loop.md) | v2 自循环：任务契约、功能地图、错误卡、考卷、租约 |
| [v3-direction.md](archive/v3-direction.md) | v3 方向：现场核对与考卷拆分 |
