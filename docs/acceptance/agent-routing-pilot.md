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

## 首次开发试跑 · 模块权限冲突

研发规则已推送。核对时本地和 GitHub main 均为 `dc46929c`。项目经理、人员、招聘、绩效和薪酬五个会话均回复已读，保留各自分支和在办状态。旧工作树仍需按主线读取，已读回执仅证明规则同步。

试跑代码在 `codex/module-permission-feedback` 的 `85663ad0`。本轮按模块验证前端反馈，不改变授权判断、接口或后端。主负责人负责浏览器验证与提交。Luna 定位旧提示，Sol 修正 Vue 组件并补组件测试，Terra 检查首轮三种宽度截图，Astra 找到后台撤权后仍可重试、第二个冲突覆盖第一个提示两项遗漏，返工一轮后独立复核无阻断。没有切换主会话模型。

| 本轮子任务 | 输入 token（含缓存） | 其中缓存命中 | 输出 token |
| --- | ---: | ---: | ---: |
| Luna 检索 | 572,459 | 509,278 | 2,349 |
| Sol 实现及补测 | 1,728,113 | 1,659,633 | 10,731 |
| Terra 截图检查 | 142,766 | 113,656 | 600 |
| Astra 独立复核 | 601,317 | 530,272 | 1,165 |
| 合计 | 3,044,655 | 2,812,839 | 14,845 |

按本次四个独立子会话各自最后一次累计用量统计，未命中缓存的输入为 231,816 token。主会话、五个接收通知的会话和其他任务不计入。没有同一任务的单模型对照或账单，不能据此推算节省比例。小范围修复优先由主负责人直接定位和验证，权限相关改动保留独立审核。下一次用同类任务比较耗时、未缓存输入、输出和返工次数。

### 复验记录

- 首次浏览器检查等待页面超时。重跑进入人员设置，确认 409 后当前模块缺少恢复按钮。第二轮复现加载期间返回 403 仍提示重试。组件测试两轮分别复现 3 项和 4 项缺陷。
- Web 目录执行 `node --test tests/module-permissions-panel.test.cjs tests/module-permissions.test.cjs tests/personnel-reference-permissions.test.cjs tests/recruitment-demand-permissions.test.cjs tests/recruitment-view-permissions.test.cjs tests/user-recruitment-viewing.test.cjs`，最终 68 项通过，含面板 24 项。旧招聘测试曾因加载器不支持相对 TS 引用而中止，已改用共享加载器及服务端能力目录，按已确认的模块授权设计验证仅有 HR 角色不能查看招聘需求。
- 在 Web 目录运行 `npx playwright test --config playwright.three-module-ux.config.ts three-module-permissions.ui.spec.ts --timeout 60000`。1440、1024、390 三种宽度覆盖模块内恢复、折叠重开、503 重试、按新版本核对差异、手动保存并清理提示，另有手机撤权案例，共 4 项通过。真实 Vue 页面使用虚构接口响应，截图保留在本地 `test-results/permission-feedback-final`。Web 类型检查和构建通过，仍有大包警告。
- 试跑改动仅在本地分支，未上线。5173 和 5174 均归其他工作树，未变更现有预览。下一步由模块负责人在归属明确的隔离环境中验证双管理员冲突、撤权与恢复，再安排业务验收。未改真实授权和工资数据。
