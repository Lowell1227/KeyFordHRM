# 系统配置清晰化验收与发布记录

## 范围与授权

- 用户2026-12-05明确要求上线系统管理配置修补，维持0.9.3。任务卡见[实施计划](../superpowers/plans/2026-12-05-system-settings-clarity.md)。
- 沿用管理员权限、凭据加密、显式保存/核验/应用和配置版本；无迁移、依赖升级、正式配置或授权调整，不运行真实外部连接或业务写入。
- 总览按钉钉、招聘、AI、薪酬分组，提供搜索/状态筛选和同页维护入口；详情分离当前生效与本次修改，保留高级字段展开和安全的配置变更记录。AI未变保存不误停用，草稿离开保护、邮箱明确停用及不确定结果回读已补齐。

## 技术验证

| 层次 | 命令/场景 | 结果与边界 |
| --- | --- | --- |
| API全量 | `node --max-old-space-size=1024 node_modules/jest/bin/jest.js --runInBand --globals '{"ts-jest":{"isolatedModules":true}}' --silent --json --outputFile=../test-results/system-settings-api-full.json` | 315套6395项通过。正常ts-jest在1024MiB首次类型转译堆不足，未产生有效测试结果；临时转译执行不改仓库配置，另正常构建检查类型。 |
| API补修 | controller与metadata/history定向Jest | 7项、38项通过，覆盖读取异常未知、薪酬双开关、进程生效版本与安全历史查询。完整全量在后三项controller断言前执行，未冒称最终6398项全量重跑。 |
| API构建 | `node --max-old-space-size=1536 node_modules/@nestjs/cli/bin/nest.js build` | 正常构建通过，最终Linux正式构建另记。 |
| Web单元 | `node --test --test-reporter=dot`运行configuration-editors/status-presentation/status-panel/remediation、system-overview-status、system-settings-ai/editor/history八文件 | 112项通过。邮箱版本不一致复合入口、总览实际版本及部署回退新增反例先红后绿；无关历史测试债务未包含。 |
| Web组件浏览器 | `node --test --test-reporter=dot tests/configuration-status-panel.browser.test.cjs` | 5项通过，虚构HTTP，不代替真实后端。 |
| Web类型 | `node --max-old-space-size=1536 node_modules/vue-tsc/bin/vue-tsc.js --noEmit` | 通过。 |
| 实际隔离后端 | `node api/test/system-configuration/settings-clarity-ui.cjs` | 16/16，真实Nest/Prisma/PostgreSQL，1440/1024/390。保存→核验→应用→记录，邮箱停用不连接、不回显凭据，AI未保存取消/放弃离开，HR/匿名拒绝；真实409保留、真实应用提交后注入503阻止盲重试并回读。 |
| AI HTTP | 同上虚构数据库中的DeepSeek假凭据 | 人工植入“已核验”夹具后，激活/机器人与无变更保存保持，真实字段更改失效。没有真实模型调用，不能称供应商连接验收。 |
| 独立复核 | 只读逻辑/模板反例 | 两轮六项P2修补关闭，无剩余P1/P2；只覆盖本轮范围。 |

隔离证据位于忽略的`test-results/system-settings-clarity/`及`test-results/system-settings-api-full.json`。浏览器首次失败为测试账号清单、API前缀、控件定位及截图动画等待等测试准备问题，已校正后全轮通过；未降低权限或业务断言。临时数据库有owner与fictional护栏、internal网络禁外连，其他既有预览不变。16项真实后端演练在最后总览版本投影补修前通过；该补修执行定向单元、组件浏览器、类型检查并进入固定Linux构建，最终真实生产只读投影单列。

## 发布状态

- 已实现、已提交并合main/推送：主体15417d01，最终版本显示补修5a2a05da。2026-12-05 22:57北京时间正式API/Web均5a2a05da、0.9.3；只替换这两个服务。
- 固定源码归档，最终正常Linux API构建与正式Web构建通过，Web沿用经核定的正式登录参数；早先15417d01构建未发布，最后补修后重新构建5a2a05da，不将旧镜像冒充最终版本。源码类型、112项单元、5项组件浏览器及最终controller7项已覆盖补修范围。
- 起始主线93138535，生产API47192c3b、Weba98fe03d、0.9.3；107条迁移完成、0未完成，本轮不执行迁移。
- 2026-12-05 22:18北京时间备份6,998,907字节，PGDMP头、`pg_restore --list`和SHA256可读；未完整恢复演练。私有目录限定当前Windows用户、SYSTEM及管理员；旧API/Web镜像保留。
- 运行配置、AI凭据、真实邮箱读取、业务权限与数据不得因本次发布改变。生产阶段仅GET/HEAD/OPTIONS检查管理员和无权角色，不点击保存/连接/应用。
- 生产公网健康JSON及目标静态资源哈希通过，环境/集成及AI设置/登录配置不变，AI凭据表摘要前后一致，快捷登录关闭；无关生产容器未替换，107条迁移完成/0未完成。本次没有执行迁移或恢复数据库。
- 生产现有管理员、人事、员工账号使用短时只读会话验证30项HTTP（含匿名401及无权403），管理员PC/手机8组页面检查通过；无业务写、无连接测试/邮件读取/模型调用，无工资或简历明细读取。这是技术只读冒烟，不是真人登录或HR办理验收。
- 发布核验时备份约39分钟，目录可读而未完整恢复演练；回退镜像为`kayford-deploy-api:rollback-system-settings-clarity-20261205`与对应Web标签，应用回退不整库覆盖后续业务。私有发布回执与哈希位于受限本机目录`D:/HRM-private-audits/20261205-system-settings-clarity`，不提交配置快照/凭据/备份。
- 自有虚构预览、代理及构建容器已释放；未动其他预览/worktree。main原两份生成声明WIP保留且合入前后内容哈希一致。
- 业务签收待系统管理员实际使用，不代表真实邮箱/钉钉/模型连接或正式薪酬可发薪。
