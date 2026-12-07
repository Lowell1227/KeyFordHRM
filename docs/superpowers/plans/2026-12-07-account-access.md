# 员工账号交付管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task; Web独立文件包按dispatching-parallel-agents并行，主负责人集成。

**Goal:** 人事管理三种交付状态，测试密码与本人密码分离，可靠区分操作来源。

**Architecture:** 沿用User、钉钉身份关联、HR显式能力及审计。认证版本撤销旧会话；保留本人密码摘要；后端决定来源，不信前端。

**Tech Stack:** NestJS/Prisma5/PostgreSQL、Vue3/ElementPlus；不加依赖。

**Spec:** [确认需求](../specs/2026-12-07-account-access-design.md)

## Global Constraints

- 严格档；最初仅开发授权，后续明确上线及312/335能力追加，限定当前确认的状态映射。ADMIN独立，不改其他权限/业务资料或清理数据。
- 基线main/origin/实时远端96153c6d；当前分支codex/account-access-20261207，原11fd467c分支保留。
- 不动其他worktree、当前占用5173、真实资料和外部通知/日程。

## Review Focus

- 暂停→恢复不丢密码、数据/权限；测试旧令牌不能恢复成为正式令牌。
- state切换与改密并发必须锁后重核本人/经办资格，撤权先提交则拒绝。
- 测试会话不允许正式设密/绑定/敏感导出/账号管理。
- 来源标记不误删正式原记录；事务失败不能留下成功来源，批量/嵌套不能漏记。
- 历史旧共享密码不能静默当本人正式凭据；新增状态非空，上线映射独立预览和确认。

### Task 1: 认证状态与会话

Files: api/prisma/schema.prisma、迁移、api/src/auth/account-access.ts/new.spec、auth.service/controller/types/dto/tests。
Interfaces: LoginResponse/user含loginMode/authMethod/accountAccessState/personalPasswordConfigured/canManageEmployeeAccounts；GET/auth/me同；change-password返回新LoginResponse。

- [x] 写状态策略/默认密码/旧版本拒绝的失败测试并观察RED。
- [x] 新增User字段和DB约束，实现登录最终状态重核及authVersion。
- [x] 新鲜本人钉钉5分钟可设密，普通改密验证currentPassword；更新递增版本并返回新token。
- [x] 模块测试及API构建；虚构PG验证迁移/两会话/并发。

### Task 2: 人事账号管理

Files: api/src/users/account-access.service/controller DTO/tests、users.service/catalog/query、auth/hr-capabilities。
Interfaces: GET/PATCH users/:id/account-access；PATCH{state:enabled|paused,version,reason?}；POST users/:id/account-password-reset{version,reason}；返回状态、版本、密码配置/关联状态和白名单审计。

- [x] RED：有显式能力的正式人事可办，无关人/test/service目标拒绝；旧version409。
- [x] 实现用户锁→fresh经办资格→目标状态/关联检查→版本递增→审计事务。
- [x] 旧重置与绑定入口禁止绕过；只读目录增加状态筛选。
- [x] 相关回归GREEN；不更改生产授予名单。

### Task 3: Web入口与反馈（独立文件包）

Owner: account_access_web；仅web/**，排除生成声明。消费Task1/2固定契约。

- [x] RED：测试横幅、禁止强制改密、三状态按钮和员工本人设密。
- [x] 更新auth.store/api/types、登录/改密、AppHeader、人员设置和列表筛选。
- [x] types/组件及PC手机真实隔离后端；同一固定预览仅主负责人最终协调。

### Task 4: 操作来源

Owner: 主负责人；account_source_design先只读给方案。Files由原子性复核确定，落入本文补充。

- [x] 确定可追溯创建/修改字段与事务内来源，列覆盖边界。
- [x] RED：test创建、test修改正式、formal修改test、回滚、批量/嵌套、后台来源。
- [x] 实现持久标记、查询/详情和筛选，不写自动删除/生产清理。
- [x] 虚构PG回归证明来源与业务同提交/同回滚。

### Task 5: 切换准备和验收

- [x] 只读初始化预览脚本，识别旧0000/000000且不输出摘要/密码，排除ADMIN；不默认生产执行。
- [x] 集中全量API/构建、Web类型、迁移/恢复和真实隔离角色/PC手机验证。
- [x] 记录失败与剩余边界；独立复核差异，修复后复验受影响场景。
- [x] 固定预览交用户；仅暂存本批文件。无本批发布授权，不发布、不改真实账号。

## 当前步骤/任务卡

- 负责人及唯一发布人：本会话主智能体。当前：已发布、312/335授权和只读页面通过，待真实HR办理签收。
- 生产API/Web6ca253b2/0.9.3，110迁移完成/0未完成，公网健康/静态资源及22项HTTP、4组角色PC手机通过；不当真人钉钉或业务签收。
- 已实现：认证/会话、HR账号管理、来源元数据及Web入口；已提交：6ca253b2已进入远端main，回执另作纯文档；已上线：6ca253b2；业务验收：待姚瑶/余焱玲实际使用。
- 下一步：两人重新钉钉登录→员工档案更多/人员设置办理已关联员工；未关联便利码仍待选择，保留现有手工核验绑定，不按姓名认领。无继续生产代办/清理授权。

## 2026-12-07 集中验证回执

### 上线后试点范围与列表简化修正

- 用户随后要求员工档案默认“在职”，正式账号仅人事4人，其他未开通；并授权自行简化“入职已取消/办理中变更”入口。此为本轮账号上线后的初始化修正，真实账号范围由本次明确指令覆盖此前101绑定启用的初始映射，不增加任何人档案/系统管理能力。
- 核实人事4人：姚瑶312、余焱玲335、方园319、俞丹093，均在职且钉钉关联启用；正式管理能力仍只有前两人，方园先前追加授权已取消。本次仅保留4人enabled，97个其他enabled员工重置pending并authVersion+1、97条逐人审计；原pending不重复改版本，ADMIN/service独立，密码/角色/业务资料/钉钉绑定保留。
- 默认在职、pending统一“未开通”；主列表保留实际任职分类，“历史记录”下显示原归档和取消入职两个既有查询，档案变更待办改为工具栏入口，原深链/权限/数据不变，不合并取消入职与离职，不自动归档或删除资料。重置保持当前选中分类，账号专员仅在职/全部，不扩档案可见范围。
- 一次性模块api/scripts/initialize-account-pilot.cjs不读默认连接/不自动执行；外部显式提供4个已核实id+工号、独立管理员和事务。按全局顺序锁员工+操作者后复验，逐人版本/审计/来源同事务，全字段指纹校验保留非目标值；缺失/重复白名单、管理员或绑定不合格整批拒绝，重放0写。
- 自有虚构PG6项通过：整批回滚、仅非试点enabled/paused改pending、密码/角色/状态保留和formal来源、重放无额外版本/审计、白名单/独立管理员及绑定门槛。API运行逻辑未变，325套6463项及原登录14场景可追溯复用；Web由专项验证/最终生产构建覆盖，不机械重跑全量API。新私有证据D:/HRM-private-audits/20261207-account-pilot；当前步骤为Web专项与发布、备份后执行明确范围的数据初始化。

- 用户最新明确“请检查好上线吧”：已授权本批API/Web、两条增量迁移、按现有钉钉启用关联初始化交付状态，以及前述312/335差量授权。生产已新增工资条，当前API/Web均1c4e0900，主线a8b3e071；已合入本分支保留其代码和项目记忆，生产108条完成/0未完成。本批目标110条完成，回滚以1c4e0900应用镜像为基线，不整库恢复覆盖后续业务。
- 生产只读账号清单221：101关联启用映射enabled、119其余员工pending、1独立服务账号；员工旧密码全是已知0000/000000或未设置，没有other_unverified独立密码。312/335有效在职且钉钉关联已启用。此清单包含离职账号，既有任职准入限制保留，不是给221人全开登录。私有清单在受限D:/HRM-private-audits/20261207-account-access，不输出摘要或凭据。
- 合并后空库106业务表全部来源追踪通过。独立复核发现新工资条的本人金额/已阅及工资批次敏感导出缺少formal边界，已暂停最终全量进行针对修补；冻结后集中重验。预览/生产构建不使用正在变化的代码。

- 用户追加明确授权：姚瑶（312）、余焱玲（335）均授予employee_account_manage，用于真实业务员工账号开通/暂停/恢复及要求本人重新设密，无审批。保留各自系统角色、其他能力及业务数据，不据此授予其他人事或更改组织。上线授权对象已确定，无需再询问这两人的授权名单。
- 追加核对：生产API仍5a2a05da，尚无本次账号管理实现/能力；因此未绕过旧API写无效权限，也未把此授权推断为整批代码发布指令。生产有效授权待本批明确上线时，通过新settings接口差量追加并审计，再用两人真实角色检查入口与边界。当前仅记录已批准待执行，不声称已授权生效。

- 原问题与需求：共享默认密码不能用于已交付账号，暂停仍需测试、恢复保留本人密码/权限/数据，测试来源可追踪。服务账号ADMIN独立。
- API最终集中全量324套6430项通过；快照951个文件可追溯。之后仅auth.service及account-login.service.spec追加canonical身份关联id回归（不依赖旧User身份副本），先RED后3套49项及API构建、真实Nest/PG13场景通过。未变范围复用全量结果，不声称最终6431项全量又执行。
- 来源3套9项、真实PG15场景及全仓迁移104表覆盖；迁移/备份恢复专项4个检查通过。最初断言把原有updated_at触发器维护时间视为业务变动；确认仅enabled映射行更新时间后，改为精确验证该例外，密码/权限/其他原字段和未映射行均不变。
- Web生产构建和类型检查通过；纯测试40项及本人钉钉错误helper6项通过，实际Vue mock HTTP6场景只列组件证据。真实隔离PC1440/手机390账号状态/来源2场景通过，0console/pageerror、0失败API、0红色提示、0外部业务请求。修掉关闭的未授权档案编辑组件仍预加载岗位目录导致红toast的问题，实际岗位越权请求已归零。
- 最终新API本人设密真实UI专项PC/手机2场景通过：页面输入→正式密码表单登录→暂停旧会话401→0000测试无设密→恢复原本人密码登录。虚构EMP已GET确认paused，自有临时5181已关闭；没有通过拦截模块或mock API改变产品逻辑。
- 集成/静态独立复核4个P1（旧公共密码改密回退、权限修改锁后资格、测试管理员薪酬授权与集成配置写旁路）已修复并回归；最终canonical关联id增量复核无新阻断。技术检查不等于真实钉钉平台或HR业务签收。
- 固定预览http://localhost:5180/login?redirect=/users；原5173属于其他worktree，未更改。5180是本轮虚构库/文件与模拟外部钉钉身份，可选虚构HR与员工；非通用全站预览。owner/pid/随机容器及端口只在本地test-results/account-access-real-preview.json记录，不入库凭据。
- 生产切换仍需用户发布指令和当前绑定/旧密码分类清单核定、备份、最终镜像与回滚基线。无真实员工、权限、密码、生产迁移或部署变更；旧强密码摘要保留但不自动标为本人可信。后台任务后续来源unknown、业务TRUNCATE/DBA/文件本体不在逐行覆盖内；不提供自动删除。
