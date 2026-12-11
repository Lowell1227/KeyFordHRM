# 月度工资工作区 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让经办围绕一个月份、四家公司总表和清楚的异常/交接完成薪酬办理。

**Architecture:** 仅 Web，复用原授权、月度摘要及批次查询；新增只读总表投影和人员详情，写入继续使用原办理页面。父工作区保留范围与列表状态，子路由承载详情。

**Tech Stack:** Vue 3 / Element Plus / Node test / Playwright。

**Spec:** [体验设计](../specs/2026-12-11-payroll-workspace-ux-design.md)。

## Global Constraints

- 基线 `3f544e57` 含已验证的薪酬缺口补齐；新分支 `codex/payroll-workspace-ux-20261211`，复用本会话独立工作树及 5186/3008 虚构预览。main/origin/实时远端 `47d23f58`，生产未改。
- 不动原保存主树、其他工作树、原 5173 和生产；不收录现存 auto-imports.d.ts 的无关换行差异。
- 不增 API、迁移、业务权限或工资合并规则，不写真实资料、不调用真实钉钉或发送通知；版本保持 0.9.3。
- 旧 URL/权限/业务状态继续有效；未知不显示零，无记录不描述成真实未付款。

## Review Focus

- 切月/切公司/换身份及刷新授权时立即清空旧范围；迟到响应和失败不能留下旧金额或将失败记完成。
- 同人多个用途、原批与补差、多个归属月不能混为一笔当月工资或自动相加；并发版本与核算版次分清。
- 只有考勤/资料审核权限不得查询工资；审批角色不补查全公司人员；无授权直达详情应拒绝。
- 详情关闭、刷新、浏览器返回后保留父范围/筛选/页码；直接详情 URL 月份不匹配需明示。
- 无待办、已核算、已批准、本批已登记实发分别显示，历史用途不出现正式发放动作。

### Task 1: 导航和命名

**Files:** `web/src/router/routes.ts`、`web/src/views/dashboard/DashboardView.vue`、`PayrollStandardsView.vue` 及导航/入口测试。

**Interfaces:** 名称按 spec；新增月度人员详情子路由 `batches/:batchId/people/:employeeId`，组件 `PayrollWorkspaceEmployeeDetail.vue`，角色能力仅 edit/view/review/approve/export/settle，保留父导航选中。root 负责父抽屉和详情事件。

- [x] 先改导航/角色及新子路由用例，运行 RED。
- [x] 最小修改菜单、标题、快捷入口和关联按钮，保留 path/已有 route name/授权逻辑。
- [x] 定向导航测试 GREEN，检查其他模块不受影响。

### Task 2: 工资总表与人员详情

**Files:** 新 `payroll-workspace-results.ts`、`PayrollWorkspaceResults.vue`、`PayrollWorkspaceEmployeeDetail.vue` 和 `web/tests/payroll-workspace-results.test.cjs`。

**Interfaces:** 总表 props `subjects: {id,name,capabilities}[]`、`month: string`、`refreshKey: number`、`suspended?: boolean`、`mode?: 'all'|'issues'|'review'|'results'`；emit `open: [ {batchId, employeeId} ]`。读取现有 `batches` 和必要的 `batch`，最多四个并行，版次取 `currentVersion`。详情从 route.params.batchId/employeeId 定位，不调用全员目录；emit `context: [{subjectId,month}]` 仅直接 URL 缺月份时补齐父上下文。

- [x] RED 覆盖 null/零、来源过期、同人多批/用途、拒绝角色、迟到请求及部分公司失败。
- [x] 实现可读结果投影、搜索/异常筛选/分页、PC 表格/手机卡片；保留用途/补差/归属标识，不做跨批次合计。
- [x] 实现只读人员详情、公式来源/异常及原办理入口；支付无记录显示未登记，取消依据取详情事件。
- [x] 定向测试 GREEN，详情/表格范围清理及键盘、长文本验证。

### Task 3: 月度工作区及流程状态

**Files:** `PayrollMonthlyView.vue`、新 `payroll-workspace.ts` 和 `usePayrollWorkspace.ts`、`web/tests/payroll-workspace.test.cjs`；必要的月度测试更新。

**Interfaces:** 复用原授权读取服务，但以 Pinia 当前授权为范围权威，守卫刷新序号变化立即挂起清理；独立公司筛选默认全部，阶段 query `stage=prepare|calculate|check|approve|finish`；月度摘要按可见公司查询，保留每家公司失败。阶段状态从原 steps 映射，无来源的核对状态使用中性文案。

- [x] RED 覆盖默认全部、明确公司过滤、无效公司直达、切月迟到、授权刷新、阶段映射及完成不等于付款。
- [x] 实现上下文、流程导航、准备/审核/归档的分组待办与总表集成；当前动作说明具体原因和办理人。
- [x] 父抽屉打开人员子路由，关闭保留筛选/分页；无写入操作嵌套或抽屉嵌套。
- [x] 定向状态与交互用例 GREEN。

### Task 4: 隔离验收与交付

**Files:** 新 `web/e2e/preview/payroll-workspace-ux.spec.ts`、专属 Playwright 配置、`docs/acceptance/2026-12-11-payroll-workspace-ux.md`。

- [x] 针对本轮缺失结构先跑真实隔离 Playwright RED，再完成新工作区的三尺寸流程。
- [x] 复用既有虚构库十月已核算/十一月未准备样本，不新增真实资料，不接管其他预览；45 人分页样本仅进程内验证。
- [x] 相关 Web 回归、type-check/build，检查最终产物和截图；不机械重复未变 API 全量。
- [x] 独立代码/视觉复核，修补受影响部分，再提供固定预览。
- [x] 只提交本任务文件；记录已实现/随本提交/未推送/未上线/真实业务待验收。

## 当前状态

实现及隔离验证完成，五项独立代码初审问题和一处分页残留已关闭；两项视觉问题最终均 resolved，独立结论 ship。最终源 72 项受影响回归、生产 Web 构建、三尺寸 18 项页面通过，282 项扩展 Web 回归及 6 项旧入口证据按变化范围复用。本任务文件随本功能分支提交，未合主线/未推送/未上线，真实 HR/财务业务待验收。记录见[验收回执](../../acceptance/2026-12-11-payroll-workspace-ux.md)。另行学习用户新文章仅公开部分，未绕过 VIP 阅读限制。

### 后续菜单直白化（用户追加）

- [x] 工资资料集中在“基础资料”，核算与结果集中在“工资记录”，默认收起且保持旧链接/权限。
- [x] 使用“社保、公积金与个税”“工资计算记录”“工资与付款记录”，同步标题、快捷入口及相关指引。
- [x] 导航 22 项、相关 Web 88 项、类型检查及三尺寸 9 项真实隔离菜单检查；核看长标题和折叠/滚动。
- [x] 本批仅任务文件随功能分支提交；生产未改，真实业务验收仍待。范围与证据见验收回执的后续章节。
