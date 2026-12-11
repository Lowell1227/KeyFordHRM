# 薪酬正式使用缺口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐已确认的绩效、考勤和人工调整缺口，为四家公司同步历史对账提供真实可办理预览。

**Architecture:** 沿用模块化单体、原参数审核、主体锁、考勤快照和更正批次。仅新增必要的来源唯一键及窗口/差异状态，默认不触发真实外部副作用。

**Tech Stack:** NestJS / Prisma 5 / PostgreSQL 14 / Vue 3 / Element Plus / Jest / Playwright。

**Spec:** [方案](../specs/2026-12-11-payroll-readiness-gaps-design.md)。

## Global Constraints

- 基线 main、origin/main、实时远端为 47d23f58；独立分支 codex/payroll-readiness-gaps-20261211。
- 仅修改本任务文件；旧主树与工资条工作树的 WIP 不触碰。共享文件由 root 集成，工作包不得覆盖相邻修改。
- 不写真实业务/权限，不发真实通知，不调用真实钉钉，不部署生产；测试仅虚构身份及数据。
- 2026-10 仅历史对账；真实金额、员工标识、附件和凭据不写代码、日志或仓库文档。
- 版本保持 0.9.3；旧批准快照、实付和正式累计不改写；首月签收门槛保留。

## Review Focus

- 保存成功但响应丢失，同来源换月/换项目、跨经办及撤权后的重试必须只计一次且不泄露原记录。
- 含薪实际金额与标准不同、明确零、月中入离职与已审规则切换不能多计或错扣。
- 传输漏取与已证实在途补卡分开；截止后当前态不能冒充截止时事实。
- 通知结果未知、站内降级与钉钉送达不混为一谈；窗口变更不能发旧提醒。
- 旧行新增空列不能使未变来源指纹失效；封账后更正与补差重试不能写回旧版。

### Task 1: 调整来源及请求防重

**Files:** 新 helper `api/src/payroll/payroll-adjustment-record.ts` 与 `payroll-data.service.spec.ts`；`PayrollLedger.vue`、`web/src/types/payroll.types.ts` 及有关前端测试；schema、DTO、data.service 和 sources 来源指纹均按工作包边界集成。

**Interfaces:** 新写入必须提供 UUID requestId、1–200 字符稳定 sourceKey；helper 在现有事务/锁/授权之后读取、核对和新增；同请求内容不一致或同来源内容变化为 409。旧键为空允许读取。

- [x] 增加失败用例，证明重试原问题、来源跨月/项目重复、冲突和撤权拒绝。
- [x] 最小实现并补数据库唯一约束，旧行不回填。
- [x] 真实 PG 并发/HTTP；Vue 组件验证未知响应后的原请求重试及成功后清空表单。
- [x] 独立评审及修补。

### Task 2: 已核工资结构的含薪/另计

**Files:** `payroll-sources.service.ts`、`payroll-calculator.ts` 及相关测试；工资标准/人工绩效前端组件与相应契约。共享 DTO/types 的变更由 root 协调。

**Interfaces:** 先核实原表公式结构与确认稿；将既有 included 的数学语义与本次实际含薪口径显式区分，参数经原独立审核后生效。不转换旧标准或重算历史批准结果。

- [x] 固定明确数学契约和手算虚构例子；实际标准仍经原独立审核生效。
- [x] RED→GREEN 验证含薪、另计、零/缺失、分段、来源变更阻断和原审批权限。
- [x] 核算明细解释固定部分、绩效部分与一次入薪；真实 HTTP 验证计算，PC/手机验证含薪表单。
- [x] 独立评审及修补。

### Task 3: 考勤窗口、异常、终审和封账更正

**Files:** 新窗口/异常服务与 DTO/控制器、原考勤适配器/同步/data.service、通知通路、考勤页面。root 协调公共 module/API/types 与工资 sources 的接线。

**Interfaces:** SystemConfig 的主体默认及单月覆盖含 revision；默认日 3、时刻未填不启用。严格拆查询覆盖、计薪阻断及可信在途补卡。窗口及原单冻结，差异键含原封账 ID/哈希、原单、时段和终审版本。补卡余额与加班最终时长只认可信适配结果。

- [x] 先固定契约并 RED→GREEN 覆盖时间边界、单月覆盖、旧版冲突、可信在途与真实漏取。
- [x] 接原审批/通知链路与幂等记录；未知送达不自动重发，预览外部发送关闭。
- [x] 接加班补偿方式与最终时长，缺来源待核；调休不再同时生成加班费。
- [x] 封账后更正进入原工资更正流程并验证同一来源只产生一次差异。
- [x] 隔离 HTTP/PG、PC/手机与独立评审；真实钉钉获准样本和送达另待业务验收。

### Task 4: 四家公司同步进度与集中验证

**Files:** `PayrollMonthlyView.vue` 及相邻摘要组件/测试；任务专属隔离夹具与验收记录。

- [x] 同月汇总所有本人授权公司，逐公司保留阻断、负责人和原办理入口；摘要无金额。
- [x] 冻结版全量 API 6,542 项通过，后续修补按受影响集合复验；最终 API build、Web type-check/build 通过。
- [x] 独立库迁移、真实 PG 并发、角色拒绝/恢复及三尺寸 15 项 Playwright 通过。
- [x] 固定本轮 5186 隔离预览入口、四家虚构资料及操作说明；不覆盖 5173。
- [x] 全分支独立评审及提交范围/敏感信息检查；本任务文件单独提交功能分支。

## 当前任务卡

- 授权：用户要求按计划补齐缺口；本轮为开发和隔离预览，生产发布未授权。
- 当前步骤：四个工作包实现、七项评审边界与两处残留修补、独立复核、构建及真实隔离验证已完成；证据见[验收记录](../../acceptance/2026-12-11-payroll-readiness-gaps.md)。
- 下一步：用户从固定入口体验，再由 HR/财务核定正式参数及获准钉钉样本，推进四家同一张总表的 10 月逐人历史对账及独立首月签收。生产发布须另行明确授权。
- 业务待办：真实制度参数、钉钉最终核定时长/补卡余额的可信字段和真实首月业务签收，分别留待核，不伪造。
- 已实现/隔离技术验收：完成；本记录随功能分支提交，未合主线、未推送、未上线、未办理真实业务验收。历史已上线能力不计作本批交付。
