# HRM 研发分派与验证记录

从 `e0380280` 开始，在独立工作树检查。三项改动分别为分派与记忆 `cc4f06a5`、预览保护 `5eecaa18`、端到端测试汇总 `62e19041`。没有修改产品页面、工资规则、业务权限或生产服务。

## 如何接手

1. 在包含本次提交且受信任的项目中读 [AGENTS](../../AGENTS.md) 和[总览](../project-memory.md)。已有分支先比对主线，不替别人切换工作树。
2. 主负责人直接处理小任务。独立工作按五类角色分派，回传结论与证据位置。优先传任务所需材料，保留高风险事项的独立复核。
3. 这轮分别用 Luna 查历史引用、Sol 修脚本、Terra 看历史手机截图、Astra 独立复核。实际调用指定了子任务模型，部分推理强度与角色默认值不同。产品设计角色只验证加载。没有改全局配置、主会话模型或自动切换每条消息。
4. 下轮可比较同类任务的输入输出 token、耗时和返工次数。缺用量记录时留空。历史截图发现的[权限冲突恢复](../modules/administration.md)单独验收。

## 本机证据

| 检查 | 结果 |
| --- | --- |
| `python -B -X utf8 scripts/check-agent-workflow.py --cli` | 隔离目录中的 Codex CLI 识别五个项目角色。原文 173,085 字符，归档对象与原文一致。总览 1,276 字符，加最大模块共 2,137 字符。未计入 AGENTS、源码、会话和工具输入 |
| `node --test scripts/preview.test.mjs scripts/preview-recruitment-demands.test.mjs` | 18 项通过。覆盖挂载来源、锁、回环地址、测试选择和错误目标拦截 |
| `python -B -X utf8 scripts/test_e2e_summary.py` | 24 项通过。脚本测试模拟外部命令。另由 Playwright 生成通过、部分跳过、全跳过、失败四种小样本，汇总退出码依次为 0、0、1、1，部分跳过单列 |
| Web 类型检查和 Playwright 清单 | `npm run type-check` 通过。普通清单 1,108 项，预览端口 5173 为 684 项，5174 为 40 项。只枚举，未运行业务用例 |
| CI | 核对 YAML 和 shell 语法，未触发远程工作流 |

## 本地测试范围

共享预览按[归属检查](../development-preview.md)操作。旧脚本和手动操作不会自动受新锁保护。

独立全量测试使用 `bash scripts/e2e-full.sh`。默认由脚本创建本轮临时 PostgreSQL。禁止借用正式库或预览库。层 B 需要独立测试对象存储，设置 `E2E_UI_DEPENDENCIES_ISOLATED=1` 和 `E2E_UI_MINIO_` 前缀的 ENDPOINT、PORT、ACCESS_KEY、SECRET_KEY、BUCKET，地址限定 127.0.0.1。需要 Redis 时另给独立的 `E2E_UI_REDIS_URL`。凭据只在进程运行环境提供。层 B 使用 33000 和 35173，缺依赖时汇总为未验证。结果查看 `e2e-report/summary.md`。

真实端到端流程、远端 CI、实际节省量和业务签收均未验证。
