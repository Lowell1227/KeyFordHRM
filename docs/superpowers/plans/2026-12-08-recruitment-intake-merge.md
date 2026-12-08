# 重复投递归并与简历接收列表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 多次投递由人事核对后归入同一人才，列表清楚展示状态、关联结果及下一步。
**Architecture:** 沿用收件的 candidateId、associatedToId、版本、幂等请求和审计；复用人才入库与私有文件访问，不建立第二套人才或应聘模型。
**Tech Stack:** NestJS/Prisma/PostgreSQL、Vue 3/Element Plus、Jest/Testcontainers/Playwright。
**Spec:** 本卡下方的已确认设计。用户在本会话确认保留原人才资料、差异人工更新，并追加列表状态和操作清晰要求。

## 目标、边界与已确认设计

- 一人一份人才资料，多次收件独立留痕。系统提示疑似重复，人事确认同一人后归并；姓名或招聘平台统一发件地址不能作为自动合并依据。
- 勾选最多20条待处理收件，选择已有 人才后合并入库；尚无人才时沿用现有核对表单新建，并在一次事务中归入所选收件。
- 原邮件、每次来源邮箱/渠道/岗位/时间、原始附件保留。相同内容不重复加入人才主附件；主附件保留原有最多3份限制，多出的资料在投递历史中可访问，不能因该限制卡住归并。
- 人才原资料不覆盖，原跟进不覆盖；批量归并仅归入人才，不自动创建、合并或重开应聘。单条入库并应聘沿用原规则。
- 列表默认待处理，可切已处理/全部；状态与主动作一致。待收→补充简历，待补资料→补充资料，待核对→核对入库，有匹配线索→核对合并，解析中→查看进度，已入库/已合并→查看人才，已关闭→查看记录。低频动作收进更多。
- 人才资料页折叠展示分页投递记录及原简历入口；仅原有招聘经办权限可读原始收件，不扩大角色权限。
- 本轮只开发、验证和固定隔离预览；没有本批新上线授权，不修改生产人才、收件或权限，不读真实邮件/调用真实AI。

## 起步与风险

- 基线：2026-12-08 main/origin实时远端3f52bb7d，已在本聊天原隔离工作区建 codex/recruitment-intake-merge-20261208 分支。
- 原web/auto-imports.d.ts和web/components.d.ts生成声明WIP保留，不提交。
- 正式API990784f1、Web8eaa8c5c，0.9.3；本轮不部署。
- 严格档：涉及共享入库事务、附件引用、批量原子性和数据范围；全量API、构建、相关UI及真实隔离后端验证。

## Global Constraints

- 不根据姓名自动合并，不把招聘平台发件地址当候选人邮箱。
- 版本冲突、权限失效、目标人才删除、处理中或失联都保留输入，不静默部分成功。
- 请求幂等及版本检查与审计保留；原应聘状态、员工数据、正式邮箱设置不改。
- 不新增依赖、不扩大权限、不新增生产迁移；沿用已有字段保存归并关系。

## Review Focus

- 同名不同人、平台邮箱及联系方式缺失不自动归并。
- 并发修改、重复点击和响应丢失后重试，不多建人才或多加附件。
- 不同岗位投递归到同一人才，但不得改变原应聘/录用或原跟进。
- 已删除/已清理/解析中/已办结记录拒绝批量操作；源记录权限与目标人才存在性在事务内重查。
- 相同文件不同文件名、超过3份历史资料、跨邮箱投递，历史可查且清理不得删已引用材料。

## Task 1：后端归并和投递历史

**Files:** recruitment-intakes.service/controller/dto/types、storage.service、相关Jest与隔离HTTP测试。
**Interfaces:** POST /recruitment-intakes/merge（requestId、intakes[id,expectedRevision]、existingCandidateId、samePersonConfirmed=true）；confirm追加relatedIntakes；GET /recruitment-intakes?candidateId=…分页；列表追加处理范围、归并数及匹配提示。
- [x] 写失败用例并观察RED：归并原子/幂等/拒绝/文件去重及历史。
- [x] 实现最小服务和契约，沿用原权限和锁；记录与文件不物理删除。
- [x] 通过模块测试，全量API和构建；最终局部修补重跑受影响3套64项。

## Task 2：收件列表及归并交互

**Files:** RecruitmentIntakesView、useRecruitmentIntake、intake-presentation、类型/API、新归并对话框、人才投递记录组件、相关UI测试。
**Interfaces:** 勾选/核对归并、已有 人才远程搜索、新建人才复用原表单；同一接口覆盖PC表格及手机卡片。
- [x] 写并运行失败UI用例：明确状态/动作、选择、归并、失败保留、权限撤回、390px布局。
- [x] 实现列表、简洁归并对话框、人才投递历史；不嵌套详情抽屉。
- [x] 类型检查、相关Playwright、三尺寸渲染及隔离后端演练。

## Task 3：评审、交付

- [x] 独立整分支复核，处理阻断发现；核对任务清单与差异，按以下功能提交保存。
- [x] 预览来源已核实：5173由薪酬任务使用，保留不动；本轮临时固定为http://localhost:5197/recruitment/intakes?keyword=虚构合并演练-demo，仅虚构数据与真实隔离后端。
- [x] 分开记录已实现/已提交/已上线/业务验收，等待本批上线授权。

## 执行记录

- 当前：Task 3收尾，原始2份生成声明WIP保留；无生产变更。详细证据见[验收记录](../../acceptance/2026-12-08-recruitment-intake-merge.md)。
- Ruling: 归并收件不覆盖已核实人才资料，不自动承接原跟进或改变应聘；来源未核实继续保留原值并标明，不猜测补齐。
- Ruling: 不做原始收件附件的物理去重/清理；只对加入人才主附件的文件按内容去重，投递证据保留。
- Ruling: 已清理材料归入已处理；收件软删除不抹掉人才投递历史和总次数。历史关联记录缺少candidateId时由原父记录补充，只用于历史查询，不改正式数据。
- Ruling: 独立评审发现批量新建可能自动创建应聘/覆盖跟进、子记录冲突后反复409和超过20条无反馈，均已修复并针对性复验；最终窄范围复核无剩余阻断。
- 真实隔离HTTP/界面已演练旧人才归并、新建人才、私有附件读取和冲突恢复；原人才资料保持，原始收件分别保留。没有读取真实邮箱，也没有代HR确认正式人才归并。
