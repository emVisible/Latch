# 仓库约定

Latch 自己的规则。改动纪律在动手前会读这份文件；社区的 skill 不能覆盖这里已经写明的约定。

## 蓝图与验收

- **每条验收必须指名一个断言它的测试或脚本，否则不算写完。**
  写法：`Acceptance: … | Verify: tests/<file>.test.ts::<测试名>` 或 `| Verify: scripts/<name>.sh`。
- 人工看过不算证据；测试存在但没走到那条分支也不算。
- 验收失败时先改测试或实现，不改验收措辞。

## 提交

- 提交前跑 `npm run typecheck && npm test`；改到安装形态或包内容时再跑 `bash scripts/smoke-install.sh`。
- 一个提交只做一件事；蓝图的偏离记在对应 `docs/blueprint-*.md` 的 §8，不改写旧行。

## 工具链

- 运行 `latch` 命令不需要 `--cwd`；在仓库目录里直接跑。
- 新增本地状态一律放 `.latch/`（已被原子忽略），入库文件只由人改。
