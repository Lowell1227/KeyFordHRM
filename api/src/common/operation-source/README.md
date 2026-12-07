# 业务行操作来源

本模块只记录安全元数据，不实现删除或清理。创建来源与修改来源分别保存：test 创建的行以后被 formal 修改，创建来源仍为 test；formal 行被 test 修改，只增加测试修改标记。追踪启用前的旧行不回填，首次修改时创建来源为 unknown、createdAt 为 null。

## 接入与事务

- `OperationSourceInterceptor` 在认证守卫之后读取服务器 `request.user`，生成自己的 requestId，忽略请求体和请求头中的来源。请求 Observable 结束、出错或取消时关闭 ALS scope，防止脱离请求的异步代码一直继承原来源。
- `OperationSourceContextService` 在无上下文时提供 unknown。后台/Cron 不根据 createdById、accountType 或当前管理员账号猜测来源；跨进程、重启和后续调度的因果来源继承尚未实现。
- `PrismaService` 包装 callback 与 batch 事务，先在同一事务执行 `set_config(..., true)`。独立 ORM 写和 raw 操作通过 Prisma middleware 在 transaction client 上重新执行；不把 root `next()` 放进回调假装同一事务。batch 保留原 lazy PrismaPromises 和返回位置。
- 数据库 AFTER ROW 触发器覆盖 INSERT/UPDATE/DELETE，包括 createMany、嵌套写、upsert、级联更新/删除和 raw SQL。业务行与来源元数据同提交、同回滚。触发器无法保存来源时业务写也回滚，不静默丢失标记。
- 物理删除保留来源事件。相同主键重新 INSERT 的 generation 递增，历史事件保留。一般主键变动保持创建来源；变更到已存在历史来源的目标键会因唯一约束原子拒绝，避免错误合并两条来源历史。

## 查询与数据边界

`OperationSourceService.list(query)`、`events(sourceRecordId, query)` 只返回安全元数据，返回结构为 `{items,total,page,pageSize}`。每页最多100条，最多第100000页；使用参数化过滤和 Repeatable Read 快照。`actorUserId` 筛选的是最后操作账号。`events` 参数是来源记录 id，不是业务记录 id。

该服务是内部读取服务，HTTP controller 必须复验 **formal + canManageEmployeeAccounts**；本模块不授予新权限。`coverage()` 返回当前业务表及触发器是否有效，发现新表未安装或触发器仅供 replica 使用时会显示未覆盖。

来源表不复制姓名、手机号、证件、工资、简历正文、配置值、密码、token 或请求原文。触发器只提取主键列并存 SHA-256 标识；复合键和自然键不保存实际值。单列 UUID 主键可作为 entityId 返回，主键哈希不向列表 API 返回。哈希用于定位，不宣称数据已匿名化。来源事件不能证明共享测试密码背后的实际自然人。

来源元数据拒绝直接新增、改写、删除和 TRUNCATE，只允许业务行触发器维护。数据库所有者仍能禁用/删除触发器或伪造 SQL 会话设置，这不是抵御数据库管理员的安全边界。客户端无法通过业务 DTO/header 指定来源。

## 覆盖与排除

2026-12-07 在自有 PostgreSQL 14 空库执行仓库全部迁移，104 个既有业务表均安装有效行触发器。安装器覆盖 public schema 的普通表/分区根表；未来新增业务表的迁移须再执行 `SELECT install_operation_source_triggers();`。没有稳定主键的新表会使安装失败，不能悄悄跳过。

唯一排除名单：`_prisma_migrations`、`operation_source_records`、`operation_source_events`。后两表不追踪自身以避免递归，另有元数据保护触发器。既有业务表覆盖名单如下：

```text
action_items, ai_provider_credentials, appeals, assessment_cycles,
assessment_period_indicator_reviews, assessment_period_review_revisions, assessment_periods,
assessment_tasks, assessment_template_snapshots, assessment_templates, audit_logs,
confirmation_applications, confirmation_meeting_attachments, contract_subjects, cycle_period_schedules,
department_change_requests, departments, employee_archive_issue_exemptions, employee_contracts,
employee_data_change_requests, employee_import_batches, employee_import_rows, employee_number_assignments,
employee_profiles, employment_records, external_identity_bindings, flow_records, goal_change_grants,
goal_change_requests, grade_results, hr_appeal_records, improvement_plans, indicator_instance_alignments,
indicator_instances, indicator_objective_alignments, indicator_progress_updates, indicator_version_items,
indicator_versions, indicator_visibility_departments, indicator_visibility_rules, indicator_visibility_users,
indicators, manager_eval_summaries, notification_logs, objectives, payroll_adjustments,
payroll_attendance_snapshots, payroll_attendance_sync_jobs, payroll_attendance_sync_sources, payroll_batches,
payroll_decisions, payroll_deduction_profiles, payroll_events, payroll_export_records, payroll_grants,
payroll_lines, payroll_net_payments, payroll_net_reservations, payroll_opening_balances,
payroll_parameter_releases, payroll_policies, payroll_reservations, payroll_settlements, payroll_standards,
payroll_versions, performance_archives, performance_interviews, personnel_reference_data,
position_change_requests, positions, probation_review_indicators, probation_reviews,
recruitment_demand_events, recruitment_demand_sync_items, recruitment_demand_sync_runs, recruitment_demands,
recruitment_intake_events, recruitment_intake_files, recruitment_intakes, recruitment_mail_reviews,
recruitment_mailbox_automations, recruitment_mailbox_runs, recruitment_mailbox_states,
recruitment_material_objects, recruitment_posting_events, recruitment_postings, self_eval_summaries,
signatures, system_configs, talent_application_events, talent_applications, talent_candidates,
talent_follow_ups, talent_interview_feedback, talent_interview_feedback_events, talent_interview_participants,
talent_interview_syncs, talent_interviews, talent_resume_files, talent_resume_tasks, talent_shares,
template_dimensions, template_indicators, users
```

业务 TRUNCATE、DDL、数据库运维禁触发器、非 public 表、Redis/文件存储对象本体不在逐行来源覆盖内；不改变现有维护脚本的 TRUNCATE 语义。文件/任务的数据库元数据行仍会追踪。普通 PrismaClient 绕过应用上下文的 SQL 写可被数据库触发器捕获，但来源为 unknown。当前 schema 未启用 TypedSQL；本包验证 Prisma 5.22 的现有 ORM/raw 入口，不宣称自动兼容未来 Prisma 主版本或额外扩展客户端。

## 成本与验证

每个普通受影响行增加一次来源摘要 upsert 和一次事件 INSERT；主键改动可能额外更新摘要定位。只提取主键，不序列化业务 payload、不联表读身份。N 行批量写的来源存储工作为 O(N)，不会只记录一条批次日志。callback/batch 事务增加一次上下文 SELECT；独立写/raw 另有事务开始、上下文 SELECT、提交的开销，独立 raw SELECT 同样需要事务以覆盖有写副作用的函数。未做真实生产负载容量或毫秒延迟承诺；来源事件持续增长，本批不自动清理，count 查询可能随数据量增加而变慢。

以下命令均在 api 目录执行：

```powershell
npm test -- --runInBand --runTestsByPath src/common/operation-source/operation-source-context.spec.ts src/common/operation-source/operation-source.interceptor.spec.ts src/common/operation-source/operation-source.service.spec.ts
node -r ts-node/register/transpile-only test/operation-source/operation-source.integration.cjs
node -r ts-node/register/transpile-only test/operation-source/operation-source.integration.cjs --full-migrations
```

专项结果：3套9项纯测试、15个真实隔离PG场景、全仓迁移及104表覆盖检查通过。先观察缺少模块/标记的 RED，另以实际失败覆盖 lazy thenable ALS、TRUNCATE 边界和 replica 触发器假覆盖后再修复；不以 mocks 代替事务证据。PG脚本每次创建自己的随机名、owner标签、256MB/1CPU、随机本地端口、无卷容器；finally 只清理自己的容器。没有操作既有5173/生产服务或真实员工数据。

全API回归、应用构建、真实HTTP认证/授权及PC/手机页面验证由主集成负责。本包未提交、未部署，也不代表业务验收。

发布集成追加：主线工资条迁移合入后重新执行全仓迁移检查，当前106张业务表全部安装有效来源触发器（增加payroll_payslip_publications、payroll_payslips）；旧104表结果属于本包初始基线。发布和角色验证由主集成记录。
