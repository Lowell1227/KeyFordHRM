# 产品全景 | 从谁办理到交给谁

孚德 E-HR 已有实际业务流程。下表用于定位，不是新增流程或权限矩阵。先从 [项目总览](../project-memory.md) 找到适用决定，再核后端能力、数据范围、对象版本及当前节点。菜单可见不代表能办。

| 业务 | 谁要办成什么 | 从哪里找 | 不能推断的事 |
| --- | --- | --- | --- |
| [工作台](../modules/workbench.md) | 员工、主管或经办找到本人事项，打开原单，返回处理下一条 | [首页](../../web/src/views/dashboard/DashboardView.vue) · [汇总](../../api/src/workbench/) | 关注不是办理；读取失败不是零；原单失效不自动打开第一条 |
| [人员](../modules/personnel.md) | 经办建立入职或再入职，独立核对档案和绩效关系，按状态办理到岗、任职或离职 | [人员入口](../../web/src/views/admin/UserManageView.vue) · [档案服务](../../api/src/employee-archives/) | 档案与确认名册是主数据。最后工作日和约定离职日作用不同，历史缺项不代填 |
| [绩效与转正](../modules/performance.md) | 员工填目标、自评，冻结的评价人办理；按配置经过复核、校准、公示等环节 | [绩效任务](../../web/src/views/task/) · [任务服务](../../api/src/tasks/) · [转正](../../api/src/confirmation/) | 岗位、组织负责人、花名册主管、上级审批人和绩效评价人不能互换；台账查看不等于可终止或删除 |
| [招聘](../modules/recruitment.md) | 经办核对需求与简历、查重、邀约、提交录用；独立确认后候选人答复，人事接收入职 | [需求与收件](../../web/src/views/recruitment/) · [应聘](../../web/src/views/talent/) · [后端](../../api/src/talent-pool/) | 提交录用须选有效获批需求。接受才占名额，撤回一次入职不等于终止录用。禁止自审 |
| [薪酬](../modules/payroll.md) | 按公司、归属月、授权节点核名单、排班、考勤、工资资料、核算、审批及对账 | [月度看板](../../web/src/views/compensation/payroll/PayrollMonthlyView.vue) · [薪酬服务](../../api/src/payroll/) | 2026-10 仅历史对账。管理员不天然看工资，资料审核、封账、导出、实付、工资条发布分别核权。不得自行决定计税、补差或绩效联动 |
| [系统管理](../modules/administration.md) | 授权管理员配置能力、核对登录与集成；经办按身份权限关联账号 | [配置界面](../../web/src/views/system/SystemConfigurationView.vue) · [认证](../../api/src/auth/) | 配置已保存、第三方已连通、本人已登录、业务已能办是四种证据 |

## 三条跨模块核对路径

1. 招聘提交录用 → 独立确认 → 候选人接受 → 人事接收。核对需求快照、占位和接收权限，不能让经办因能操作应聘自动取得档案编辑权。
2. 人员变更 → 绩效关系审核 → 周期任务。对比原始档案、当前申请和已冻结任务；不能因变更主管而重算历史。
3. 任职有效期间 → 发薪公司与排班 → 考勤封账 → 月度对账。不要按某个历史口径臆测最新公司映射。读当前模块页和代码；人工金额、月度公示、实发记录不能互相代替。

## 首轮样例：只读追踪，不造申请

从 [工作台行](../../web/src/views/dashboard/DashboardOperationRows.vue) 的返回上下文开始，进入人员页，查 [退回编辑器](../../web/src/views/admin/components/ReturnedPerformanceEditor.vue) 的原单复核、版本、原因和输入保护。沿 [档案请求](../../web/src/api/employee-archives.api.ts) 的 `reviseReentry` 到 [控制器](../../api/src/employee-archives/employee-archives.controller.ts) 和 [服务](../../api/src/employee-archives/employee-onboarding.service.ts)。名字含 reentry 不足以判断仅支持再入职。核查首次入职和再入职各自适用条件、可变字段、谁能重提、谁接手与返回时是否重读队列。
