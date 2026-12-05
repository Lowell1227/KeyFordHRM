# 系统配置清晰化与安全保存实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 管理员清楚当前生效、草稿、核验和下一步，修复误停用、丢输入、漏待应用及邮箱停用陷阱，并提供配置变更记录。
**Architecture:** 沿用现有配置与AI服务、RuntimeSettings、管理员边界和审计；无迁移，不建立新配置引擎。前端统一功能分组与编辑布局，保持原深链及业务入口。
**Tech Stack:** NestJS/Prisma/PostgreSQL、Vue3/Element Plus。
**Spec:** 用户在2026-12-05收到九项评审和分批方案后明确要求“上线”。原评审稿为本机 `2026-12-05-system-settings-review.md`；本计划将必要内容固化如下。

## 目标与边界

- 故障修复与体验统一，严格档：涉及配置生效、管理员只读查询及AI保存行为。
- 发布授权：本轮用户明确“上线”，实现并验证后由主负责人单次发布API/Web。维持0.9.3。
- 不更改任何正式配置值、凭据、权限、真实业务数据，不连接真实邮箱/模型/钉钉，不通知、不重建基础服务。
- 保留凭据加密/不回显、显式保存/核验/应用、版本冲突、授权、审计和薪酬业务门禁。
- 不覆盖main两份生成声明WIP、他人worktree和现有预览。

## 起步事实

- 2026-12-05，Asia/Shanghai；工作区`performance-response-fix-20261126/HRM`，已从干净93138535建立`codex/system-settings-clarity-20261205`。
- HEAD/main/origin/main/现场远端均93138535；生产API47192c3b、Weba98fe03d、0.9.3。
- 上轮只读62项通过，另纯内存复现AI dirty路由更新放行及通过核验未应用版本漏队列；不是本轮修改后的验证。

## Global Constraints

- 不新增依赖、不迁移，不改现有功能授权或业务规则。
- 当前真实状态与编辑草稿分离；失败/未知不能显示关闭或正常；连接/完整性/样本核验范围明确。
- 无变化AI保存不新增版本、不取消核验、不停用；真实变更继续失效保护。
- 邮箱关闭后主动作不得重新启用，停用不要求真实连接；版本/权限仍校验。
- 不把配置开启等同授予工资权限；不把平台可用等同业务已验收。
- PC1440/1024与手机390验证；所有演练使用虚构隔离资料。

## Review Focus

- 配置草稿与运行开关相反，或通过核验未应用：显示两者、不漏待应用。
- 不变保存与真实替换：前者无副作用，后者保留重新核验。
- 网络断开、409、403、账号切换：保留可保留输入、禁止盲目重复写或越权。
- 不启用可选服务商不报运行故障；启用但缺依赖要显式定位。
- 配置历史只输出动作/时间/字段名/版本/办理人，不输出凭据、原配置快照或其他业务审计。

## 工作包与验收

### A：AI保存与输入保护
- [x] 先补反例，复现无变化保存与离开漏保护。
- [x] `api/src/ai-progress/ai-config.service.ts`及定向测试：无变化保存幂等；真实变更保留核验失效与审计。
- [x] `web/src/views/system/AiServiceConfigView.vue`及独立测试：全部服务商/名单脏状态、离开/刷新保护，busy阻断，显式机器人命令、显示真实状态及保存反馈。
- [x] 无变化按钮不写入，成功动作不清其他未保存草稿/名单；核验/读取失败保留输入。

### B：配置总览与分组
- [x] 先补待应用漏项、可选未配与未知状态用例。
- [x] `ConfigurationStatusPanel.vue`、`configuration-status-presentation.ts`、`SystemOverviewView.vue`及对应测试：按钉钉连接/招聘接入/AI能力/薪酬设置分组；关键词/状态筛选、紧凑行、当前状态/下一动作；待应用可找；移除陈旧静态建设清单。
- [x] 原`/system?configuration=...`定位及权限不变；不改router和公共链接默认行为；仅新增同页导航可选属性。

### C：当前运行元数据与安全变更记录
- [x] `api/src/system-configuration/`服务/控制器及测试：返回仅安全只读runtime元数据，实际读取RuntimeSettings；历史GET仅当前管理员，记录按该配置ID/允许的动作与字段白名单过滤，有限分页稳定排序，不泄漏newValue其他内容。
- [x] 契约：view增加`runtime:{source:'database'|'deployment'|'none', revision:number, enabled:boolean|null, flags:{key:string,label:string,enabled:boolean|null}[]}`；`GET :id/history?page=1&pageSize=20`返回`{items,total,page,pageSize}`，item仅`id/action/createdAt/actorName/revision/appliedRevision/fields:string[]`；查不到操作人标未记录，不回传账号敏感字段。
- [x] 核验/应用原权限与事务不变；无真实外部调用。

### D：配置详情与集成（主负责人）
- [x] 前端API契约、SystemConfigurationView及历史面板：当前生效/本次修改分区；草稿开关有开启/关闭文字；单主动作与可见反馈；高级身份映射可展开，必填缺失不隐藏。
- [x] 邮箱启用/停用分开、停用确认，保持核验和明确应用；未知结果要求回读。
- [x] 配置记录复用审计白名单，独立于自动任务运行记录；原路径保留。
- [x] 默认编辑入口同页继续；仅系统配置内部的导航改动，不全局改所有业务链接。

### E：验证、集成及发布（主负责人）
- [x] 独立复核所有改动，针对性修正。
- [x] 定向测试、全量API、API构建、Web类型/正式构建、隔离真实后端PC/手机；错误注入与真实HTTP分别报告。
- [x] 固定提交并合main/推送，保存原镜像；新鲜备份及可读/必要恢复验证；核实生产配置、迁移、资源和并行发布。
- [x] 只替换API/Web，外网JSON、资源及管理员/HR/无权角色只读冒烟；无配置写。更新验收与项目记忆。

## 接口/文件冲突预检

| 包 | 自洽与共享边界 | 决定 |
| --- | --- | --- |
| A | 只写AI服务与AI页面，不碰通用配置服务/页面 | 独立 |
| B | 只写总览三文件与其测试，不碰通用编辑器/API类型 | 独立，继续消费旧status契约 |
| C→D | C新增安全runtime/history，D消费 | 本文冻结契约，C不写前端类型 |
| A→D | 同用AI API但D不改其页面/服务 | 不共享文件 |
| B→D | 都提供配置入口，但D只维护编辑路径 | 保留旧深链，不新增重复菜单 |
| 全部→E | 共用测试资源 | 单元可轻量分别运行，重型构建与全API由主负责人串行；禁止并行发布 |

## 当前进度

- 主负责人/唯一集成发布负责人：本会话。
- 当前：A/B/C/D/E完成，独立复核提出的六个P2反例及总览同源版本补修已回归；正式API/Web于22:57切换至5a2a05da，0.9.3。
- 验证：完整API315套6395项通过（临时isolatedModules转译执行，另正常API构建检查类型）；随后只读状态补修相关controller7项、metadata/history38项通过。Web相关Node112项、浏览器组件5项、类型检查通过。真实隔离Nest/Prisma/PostgreSQL下1440/1024/390共16场景通过，含真实409、实际应用后注入响应503再回读，以及AI不变保存HTTP。AI已核验状态来自明确虚构夹具，没有调用模型；不同于真实供应商联调。最后总览实际版本/部署回退补修另做定向覆盖，不重复未变范围全量。
- 发布准备：正式API47192c3b、Weba98fe03d，功能基线已包含主线既有更新；无迁移、依赖或权限变动。新备份PGDMP及目录可读，未完整恢复演练。保留旧镜像和main两份生成声明WIP。
- 阻断：无。最终正常Linux/API、正式Web构建、30项生产只读HTTP及8组PC/手机通过；集成/AI配置及凭据、登录、权限与无关生产容器不变。自有临时资源已释放。
- 已实现：完成；已提交：15417d01及5a2a05da均已合main/推送；已上线：API/Web5a2a05da；业务验收：待管理员实际试用。见[正式回执](../../acceptance/2026-12-05-system-settings-clarity.md)。
