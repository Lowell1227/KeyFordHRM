# HRM 项目总览

从本页跳到任务涉及的模块。查某项规则时先找生效决定和对应证据，查当前代码或生产状态时核实现场。历史记录中的下一步、旧授权和试用数字仅对当时有效。

## 接手位置

- 2026-12-28 [离职双日期核对提醒](acceptance/2026-12-25-resignation-date-warning-release.md)已仅发布API `a734f551`，主线功能`cf0c7850`；Web仍`2ec9c15b`，121项迁移未变。原单两个日期有效且顺序正确后自动隐藏专属核对提醒，不删除审计或更改审批状态；隔离电脑/手机流程通过，真实HR补齐待签收。保留前轮PDF校验修复。

- 2026-12-25 [招聘 PDF 简历校验](acceptance/2026-12-25-resume-pdf-validation-release.md) 已发布 API `27ce0549`，仅包含 PDF 名称校验修复，主线功能提交 `33c9c3b5`。Web 仍为 `2ec9c15b`，121 条迁移保持一致。单份原件上传、回读及识别通过，42 份历史 PDF 仅做离线校验。

- 2026-12-25 [离职两个日期](acceptance/2026-12-25-resignation-two-dates-release.md)已发布，API/Web均为`2ec9c15b`，基于原生产`e4933bfc`叠加本轮改动。最后工作日管登录截止，约定离职日管任职及计薪区间；121项迁移完成，无历史回填。主线功能`42ad9091`/`f4bd5045`与发布移植分别保留，未将主线其他登录/绩效改动一起上线。真人办理待签收。

- 2026-12-23 [薪酬上线回执](modules/payroll.md)记录版本 0.9.3，API 和 Web 已从 `7726eee2` 更新至 `e4933bfc`，新增钉钉考勤计划时刻对照，保留 `hrm.yoyoo.work` 回调。主线对应薪酬代码截至 `64eaf06e`，另有未随此版上线的登录和绩效改动。10 月正式同步及人事签收待完成。
- 上一版功能基线为 0.9.3，[应聘列表读取续修](acceptance/2026-12-21-talent-portfolio-upload-release.md#同日应聘列表读取续修) 的 Web 对应 `93894e04`，API 为[预计转正日期联动](acceptance/2026-12-21-probation-date-linkage-release.md) 的 `e2c39fce`，保留此前[人员办理与权限恢复](superpowers/plans/2026-12-18-hrm-optimization-queue.md#正式发布回执) 及[薪酬页面](superpowers/plans/2026-12-15-payroll-monthly-journey.md#月度工资导航与批量纠错发布回执)。版本号无法区分各次发布，部署前分别核对运行镜像与主线差异。
- 工程改进从 [AGENTS.md](../AGENTS.md) 进入。已有计划或验收记录即任务卡。开发、提交、上线和业务签收分别核验，分支或镜像存在只能证明其中一部分。
- [跨 AI 交接](handover/README.md)：本机 Codex 与 WorkBuddy 共用原 HRM 仓库及唯一的 `main`，以工作树隔离任务。只读接手先核对[工作树归属](handover/environment.md)，不要从旧压缩包或单独副本继续开发。
- 业务信息以 HRM 已确认档案为准。薪酬、人员、招聘和绩效授权分开判断。真实资料、授权、外发、审批、生产操作按本次任务核定范围。
- 生产使用 `kayford-deploy`。本机虚构预览固定在 5173，[先检查占用和归属](development-preview.md)。不要因检查报告或阅读本页启动、替换服务。

## 只读相关模块

| 任务 | 从这里开始 |
| --- | --- |
| [工作台](modules/workbench.md) | 入口、办理人、待关注、深链、报表失败 |
| [人员](modules/personnel.md) | 员工档案、组织关系、合同、入离职、待办提醒 |
| [绩效](modules/performance.md) | 周期、目标、评定、公示、转正、终止和历史 |
| [招聘](modules/recruitment.md) | 招聘需求、简历收件、人才、应聘、录用、名额 |
| [薪酬](modules/payroll.md) | 公司授权、月度名单、考勤、终审、工资条、首月签收 |
| [系统管理](modules/administration.md) | 权限、登录、关联钉钉、集成配置、验收身份 |

任务跨模块时只增加直接依赖。例如员工看工资条先核薪酬发布版本和本人身份，排查菜单时再看工作台。每份模块页保留有效边界、最近证据和待签收项。涉及交互再查[页面标准](ui/business-list-page-standard.md)。

## 如何更新

1. 业务决定或已交付能力变化，更新所属模块对应段落，附原决定或最新验收链接。有冲突时标明适用时间和保留的历史行为。
2. 操作流水、未通过项和每轮测试结果保留在任务自己的计划或回执。主线新增模块、交接入口或整体基线变化时才改本页。
3. [原始建设记录](project-memory.archive-e0380280.md)保留至 `e0380280` 的全文和相对链接，供定点追溯。先用 `rg -n '^##+ .*关键词' docs/project-memory.archive-e0380280.md` 找标题。旧快照不参与默认加载。
