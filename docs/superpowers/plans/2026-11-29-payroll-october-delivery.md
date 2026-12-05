# 10 月薪酬对账与月度看板开发任务

> 这是按主线 AI 研发流程 v0.1 整理的任务卡。项目经理负责开发拆分、集成与交付；需求会话逐项收集业务确认。实现时沿用已确认的范围和现有权限。

**目标**　经办人能在月度看板打开 2026 年 10 月，核清发薪人员，拉齐并封账考勤，算出税后实发，逐人对照财务历史记录，再交配置的独立复核人和最终审批人签收。真实人员只在受控角色配置维护，不写入源码或虚构夹具。

**实现范围**　沿用 HRM 的人员档案、钉钉只读取数、工资资料审核、算薪、首月签收和工作台。技术验收先用虚构数据。10 月仅试算与对账，禁止从对账入口产生正式工资表、实发登记、付款或正式累计。11 月仍是正式算薪目标，12 月 10 日是计划发薪日。正式开通、业务数据操作与生产发布沿现行授权流程。

**起步事实**　2026-11-29 北京时间。需求工作区 `codex/payroll-company-scope` 的 `26092731` 是已验证的归属配置增量，`git cherry` 显示主线尚无等价提交。本地 main、origin/main 和实时远端均为 `48657d8198d4cadd0d5ccf0ffb3093ea53e45a28`，生产 API 和 Web 均为 `550c09cc`。主线已新增运行配置服务，考勤和薪酬接入须沿用该实现。已从主线只读采用 AGENTS.md、研发流程及任务卡，保留旧工作树和其他会话改动。

**风险档位**　交办文档走快速档。人员范围、取数进度、对账签收涉及数据、权限和审批，集成走严格档。看板按受影响权限和 PC／手机实际路径验证。

## 项目经理接手检查点（2026-11-29）

### 2026-12-05 专项集成验收

- 先发布非薪酬a98fe03d及回执07da653b，再在独立集成分支合入本节C；不混入通用发布。4套86项、API正常构建、fixture护栏4项及真实隔离后端PC/手机8项通过，独立审查无重要问题，见[专项验收](../../acceptance/2026-12-05-payroll-monthly-state.md)。
- 种子首次被既有扣缴日期及payDate/netSnapshot CHECK拒绝，修正虚构资料、调用原快照哈希和形状校验后通过，不改数据库约束。没有真实数据、配置、授权或发薪操作；下方“尚未运行”是实现者交接时点，不代表本次父任务最终结果。
- 专项47192c3b已合main/推送，17:49只发布API，Web保持a98fe03d，均0.9.3；17项生产HTTP及6组角色PC/手机只读通过。无迁移/配置/授权/真实工资操作，复用48分钟前可读备份及保留旧API回退。10月真实名单、考勤与逐人实付对账业务签收未因此完成。

### 2026-12-05 薪酬专项 C：月度状态投影修补（独立实现，待专项集成）

- 独立工作树 `C:/Users/lwei/.codex/worktrees/payroll-monthly-state-20261205/HRM`，分支 `codex/payroll-monthly-state-20261205`；base/main/origin/main及本轮实时远端核对均为 `1e119953`。父任务卡为 `2026-12-05-handoff-correctness.md`，仅引用分工，不改父树的A/B/D内容。正式 `6e176f8d/0.9.3`为交办基线，本专项未连接生产复核。
- 模块档，只修 `payroll-monthly.service.ts`、专属测试和本任务卡，不改授权、算薪、审批、首月门禁、迁移或工资数据。薪酬不进入本轮通用五项发布；10月名单 → 考勤封账 → 逐人实付对账的优先顺序不变。
- C1：无批次、税前阻断或部分批次无实际发放日时，已提交扣缴不得漏成“资料主管审核完成”。日期未核定显示扣缴待审/待核对及未知本月数量，保持当前主管与原单入口；已核定日期只计对应日期的真实待审资料，主体/域/主管关系过滤不变。
- C2：核算进度保留最新草稿，结果单独选择有效已批准批次；组合 `payroll_view + payroll_settle` 与仅 `payroll_settle` 都能定位同一可办实发原批次，不混入对账、作废或最新版本未批准批次，不向摘要输出金额。
- 实现：未知发放日（包括只有部分批次有日期）时只读同主体/域、按现有主管关系过滤的已提交扣缴元数据；状态为待审/等待原主管或待核实，本月数量为未知，不按例行次月日期推断。日期齐全后精确限定实际发放日；唯一待办带 `releaseId` 直达原资料审核。核算仍选原最新草稿，结果独立从最新版本已批准的有效正式批次选择，优先未办结；有导出/实发能力的当前可办结果不被新草稿缺项遮住。摘要无金额，DTO/Web无需变动。
- 源码自查：保留 `payrollParameterReviewerWhere` 的在职、原直属主管、有效经办授权和禁止自审条件；保留主体/域、最新版本、批准状态、用途及读取结束时撤权复查。原结果页、审批、导出及实发API的既有门禁未变。本轮只有自查，不冒称独立评审。
- RED：新增反例在旧服务得到9失败/34通过，明确复现扣缴 `complete/0`、缺原单链接及组合能力被草稿遮挡；另补“未知日期且空待审不能报完成”反例，旧服务1失败。首轮测试配置有ts-jest旧选项弃用警告，改为仅本次内联编译配置后消除，未改仓库tsconfig或依赖。
- GREEN：最终4套86项通过（本服务45项、月度控制器边界、月度名单、资料审核服务），无失败或跳过；`git diff --check`通过。服务/名单/审核为虚构Prisma测试替身；控制器为进程内Nest/supertest边界，不是实际数据库、完整认证或浏览器验收。只读使用父树现有CLI/NODE_PATH，`isolatedModules`转译，未执行类型/生产构建或Prisma生成。
- 当前步骤：实现、定向验证及自查完成，代码/测试/本节同一独立本地提交交接（哈希见交接回执或本节所属提交）。下一责任人：薪酬专项集成负责人；不得纳入通用五项发布。
- 验证边界：只跑小型定向API单测；通过父树CLI与只读NODE_PATH加载既有依赖，禁止安装/生成/改共享node_modules，不跑全量API、build、浏览器或服务。后续专项集成仍须补API构建及真实隔离后端PC/手机、权限/原单回归；本轮不merge/push/deploy，不启用生产或钉钉。
- 专项预览门槛：基于届时已发主线独立集成；在统一协调的真实隔离后端、虚构主体中验证 `2026-10` 未知日期/已有日期/税前阻断、主管原单与月份保留；同月新草稿+旧批准未结清批次，以仅实发、查看+实发、仅查看、无关复核及跨主体账号PC/手机对照，摘要无金额。原 `/payroll/monthly` 是接入路径，本次未启动或切换预览，不把历史5174入口当本补丁预览。
- 正式门槛：专项技术验收、独立审查及固定发布目标后，重新核对main/运行API与Web/迁移基线、适用发布授权、备份及回退，仅更新受影响API并做授权原单只读冒烟；不靠本专项开启正式薪酬、补真实资料或代办发薪。10月真实资料/考勤/财务对账及业务签收仍按原依赖办理。
- 状态：已实现并完成定向技术验证；本地独立提交；未合main、未推送、未上线、未业务验收。本节仅追加已上线功能的修补，不重建下方已交付能力；历史结果不冒充本次验证。

专项复现命令（在本专项根目录运行；仅进程环境、无依赖安装/生成）：

```powershell
$deps = 'C:/Users/lwei/.codex/worktrees/performance-response-fix-20261126/HRM/api/node_modules'
$root = (Get-Location).Path.Replace('\','/')
$env:NODE_PATH = $deps
$env:NODE_OPTIONS = '--max-old-space-size=512'
$config = @{ rootDir = "$root/api/src"; testEnvironment = 'node'; moduleFileExtensions = @('js','json','ts'); moduleDirectories = @('node_modules',$deps); moduleNameMapper = @{ '^@/(.*)$' = '<rootDir>/$1' }; transform = @{ '^.+\.(t|j)s$' = @("$deps/ts-jest", @{ tsconfig = @{ module = 'commonjs'; target = 'ES2021'; experimentalDecorators = $true; emitDecoratorMetadata = $true; esModuleInterop = $true; isolatedModules = $true }; diagnostics = $false }) } } | ConvertTo-Json -Depth 10 -Compress
node "$deps/jest/bin/jest.js" --config $config --runInBand --no-cache --runTestsByPath "$root/api/src/payroll/payroll-monthly.service.spec.ts" "$root/api/src/payroll/payroll-monthly.controller.spec.ts" "$root/api/src/payroll/payroll-monthly-roster.spec.ts" "$root/api/src/payroll/payroll-parameter-releases.service.spec.ts"
```

#### C专项真实PG及PC/手机验收准备（未执行环境验收）

- 产品补丁保持独立 `da185ca6`。本次只新增测试helper、护栏测试、专用Playwright配置/用例及本节，单独本地提交；当前本地main/origin/main已为通用 `a98fe03d`，未合入本专项，不改父树、runtime或主线，未核生产切换。
- Helper：`scripts/fixtures/payroll-monthly-handoff.cjs`，导出 `seedPayrollMonthlyHandoff({ prisma, databaseUrl, fixture })`。`prisma`可传父现有客户端；不传时只用显式 `databaseUrl` 构造客户端并在结束释放。URL只接受loopback PostgreSQL及带独立handoff名称段的库（如 `hrm_handoff_20261205`），禁止host/service/dbname覆盖；事务中再核 `current_database()` 与显式URL一致。无环境/.env/私有文件发现或真实配置复制，不改运行开关、账号、首月签收或工资规则。错误只报阶段/门禁代码，不回显连接串。
- 父传 `fixture.fictional=true`、`fixture.actors.{editor,reviewer,manager,employee,stranger}`；每项为显式UUID或 `{id,token}`（helper只读id）。五人须唯一、在职、非纯评审、无归档/删除/钉钉绑定；editor现有 `directManagerId` 必须等于manager，否则写入前拒绝，不替父修改共享身份。传入客户端的连接由父可信创建，helper仍核验实际库名；URL和客户端均不可来自生产配置。
- 最小seed仅新增三个虚构主体：undated有经办授权及1份提交给原直属主管的扣缴，无工资批次；results有editor的 `payroll_view + payroll_settle` 和reviewer的仅 `payroll_settle`、旧formal approved元数据/两条虚构历史决策、同月reconciliation calculated及更新formal draft；foreign无任何授权。所有日期/零输入/系数均仅作虚构显示，未调用工资计算或导出。每次显式seed创建独立新主体；父只调用一次并保留返回receipt，测试本身不seed/清理。
- **证据限定**：approved和校验快照是直接构造的合成投影夹具，未结算、无工资行/实发/税务累计，也无首月签收；不是完整算薪/审批流产出的正式结果，不证明可付款、真实审批或首月完整闭环。2026-10的formal类型仅存在虚构技术夹具，用于结果选择与可读边界，不改变真实10月仅对账的业务规则。
- UI：`web/e2e/preview/payroll-monthly-handoff.spec.ts`及`web/playwright.payroll-monthly-handoff.config.ts`。父只通过 `HRM_HANDOFF_FIXTURE` 传内存对象JSON，不传文件路径。结构为 `{ fictional:true, webURL, apiURL, actors:{editor:{id,token},reviewer:{id,token},manager:{id,token},employee:{id,token},stranger:{id,token}}, payrollMonthly: receipt }`，webURL/apiURL是显式loopback HTTP origin；不得放数据库连接串。配置不加载dotenv、不设globalSetup/webServer，不启环境。
- 四组用例 × PC1440/手机390，共8项待父运行：manager真实身份回读、未知payDate扣缴待审/未知数量及releaseId原单与月份；组合/窄实发均从看板进入同一旧批准原批且草稿核算进度独立，月度摘要无金额；跨主体及陌生人403，窄实发不可读draft/reconciliation。全程真实GET，不伪造响应，浏览器拦截非loopback及非GET；不点击审核、下载、封账或付款。trace/video关闭，截图只含虚构页面。
- 本次只做Node护栏4项及helper语法检查、两个TS文件内存转译语法检查，均通过；没有连接PG、启动服务器、运行Playwright、安装/生成依赖或构建。真实PG种子/HTTP/8项页面结果仍待父收证，不能据准备完成声称预览或验收通过。

父现有受控runner中调用（以下变量均由父显式传入，不读任何私有文件或自动取环境配置）：

```javascript
const { seedPayrollMonthlyHandoff } = require('C:/Users/lwei/.codex/worktrees/payroll-monthly-state-20261205/HRM/scripts/fixtures/payroll-monthly-handoff.cjs');
const receipt = await seedPayrollMonthlyHandoff({ prisma: parentPrisma, databaseUrl: explicitHandoffDatabaseUrl, fixture: handoffFixture });
// Merge into the private in-memory UI object; never print tokens or databaseUrl.
const uiFixture = { fictional: true, webURL: explicitWebOrigin, apiURL: explicitApiOrigin, actors: explicitActorsWithTokens, payrollMonthly: receipt };
```

父把该 `uiFixture` 序列化注入子进程的 `HRM_HANDOFF_FIXTURE` 后运行，复用父已有Web依赖，不从本树启动环境：

```powershell
$parent = 'C:/Users/lwei/.codex/worktrees/performance-response-fix-20261126/HRM'
$own = 'C:/Users/lwei/.codex/worktrees/payroll-monthly-state-20261205/HRM'
$env:NODE_PATH = "$parent/web/node_modules"
node "$parent/web/node_modules/@playwright/test/cli.js" test --config "$own/web/playwright.payroll-monthly-handoff.config.ts"
```

### 2026-11-30 发布授权与进行中检查

- **最终状态**：`c9a6a008`已合main/推送，API/Web在北京时间15:40:15均完成切换；34项正式HTTP和三类原角色PC/手机6组只读通过，无业务/权限/配置写入。最终镜像真实PG双连接验证重算后的旧签收拒绝，历史保留。详见[发布回执](../../acceptance/2026-11-30-payroll-october-release.md)。
- **当前步骤/下一责任人**：技术发布完成，等待HR经办维护核定的10月资料，资料主管审核后开展真实考勤覆盖和财务逐人对账，工资复核/最终签收另行独立办理；不代填、不代审、不默认已发薪。以下是发布前检查过程，不代表仍待上线。

- 用户明确确认正式站受控试用范围后答复“是，请上线”。本轮发布名单核对、资料办理、考勤封账恢复、10月逐人历史实付对账和月度看板；不代录真实资料、不代办签收，不办理正式工资或实发。
- 功能固定`4d557d1b`；本次现场核对main/实时远端`48657d81`、API/Web均`550c09cc`。无Prisma模型/迁移或依赖锁变化，其他工作树及5173/5174预览保留。
- 正式只读核实原三类角色与所需能力均在，无需扩权；本主体10月已审规则/标准/扣缴、考勤及对账批次均0，旧批准签收及在办签收也0。HR上线后先配置资料，不能把空白视为零工资或已完成考勤。
- 独立发布复核发现旧签收未比对对账批次当前版本。新增回归在旧代码真实失败；修后门禁锁后核验真实批次及最新计算版本，重算使旧签收失去正式放行资格，历史不重写。94项定向及新鲜全量API308套6230项通过；独立源码复核无新增阻断。
- 当前步骤：最终固定源码API构建、复用未改Web正式产物、真实双连接门禁验证和备份/回退检查。下一责任人为本轮唯一发布负责人；所有条件通过后仅切换API/Web，做既有角色生产只读冒烟。结果另见发布回执，不将授权或技术上线写作业务签收。

- 用户在本会话明确接手四项开发并交隔离预览验收，暂不上线。当前工作区复用`performance-response-fix-20261126/HRM`，从干净主线`48657d81`建立`codex/payroll-october-20261129`；未切换或修改其他工作树。
- 现场只读核到正式API/Web均`550c09cc`运行，不访问真实工资。主线已有RuntimeSettingsService；已有工资资料、封账、税后核算、独立签收复用，禁止另造平行流程。
- 已核对`git cherry`及补丁，归属`26092731`选择性集成为`bc5a6fa4`，任务卡`393b04fa`为`0901949d`；未合入main、未推送。新增交付仍待实现/验证，不沿用历史通过当本轮验收。
- 写入分工：主负责人负责名单解释/分页、月度摘要API及整合；Hubble负责考勤同步/面板；Rawls负责历史实付证据/签收；前端工作包负责新看板和名单页。共享模块注册、公共契约由主负责人统一接入，不跨包覆盖。
- 本轮技术选择：历史比较优先复用SystemConfig版本记录、同主体锁和PayrollEvent审计，不新增平行审批。未核定的真实归属、日历、历史实付及扣缴资料留空；需求会话继续收集，隔离虚构开发不等待或冒用真实数据。
- 资源与预览：起步Windows可用约3.4GiB，定向测试限并发，最终严格档统一验证；固定5173目前属于并行招聘工作树，先不覆盖，验证环境须独立守卫且只含虚构资料，最终提供一个明确入口。
- 当前步骤：四项开发已集成，严格档与实际端到端验证已完成，准备本机固定预览供用户验收。真实对账和业务签收未完成，不推进生产发布。

**依据**　[发薪公司配置及隔离证据](2026-11-27-payroll-company-assignment.md) · [正式启用准备清单](../../requirements/2026-11-22-payroll-formal-readiness.md) · [10 月现有办理入口](../../acceptance/2026-11-23-payroll-october-entry.md)

## 一、发薪归属及 10 月名单核对

**范围**　先核对 `26092731` 的补丁和最新主线，只集成相关增量。复用有效任职历史、经审核的发薪公司规则及人员例外。经办按发薪公司和自然月预览人员范围，主管审核后供考勤和核算使用。

- [x] 增加名单核对视图，显示已纳入、待定发薪归属、档案日期冲突和明确排除，列出原因及可办理入口。待核人员取自经确认的候选范围，跨主体只展示授权范围内的明细。未配置归属的应核人员不可悄悄消失。
- [x] 实测一家覆盖多个归属公司、两家分办、个人例外、月中入离职或调动、已到岗但归属缺失、重复归属和跨主体拒绝。对同一员工同一天的重复归属报冲突。核对完成后的人员范围与考勤快照、对账版本可追溯。

实现入口 `api/src/payroll/payroll-employment-scope.ts`、发薪候选及主管审核服务、`web/src/views/compensation/payroll/PayrollEmployeeScopeEditor.vue`。

## 二、钉钉考勤取数、异常处理和封账

**依赖**　任务一提供已核人员范围。真实办理另需 10 月应出勤日历、需读取的假勤终审规则和正式应用取数验证。

- [x] 复用现有持久任务。员工或日期的局部异常单独留待补取或核对，其他授权人日可继续取数。主体身份或连接级阻断暂停该任务并说明原因。页面区分应取、已覆盖、待补取、待核对，定位对应人日和原证据。
- [x] 实测一个人缺记录时仍能取到另一人的记录、重复执行与中断续跑不重复、审批更正后局部补取、漏覆盖或未处理异常拒绝封账。现有缺勤核定、版本追溯和权限规则保持有效。
- [ ] 业务验收以正式应用的真实授权范围为准，用已核定的 10 月名单验证排班、打卡及适用的假勤终审覆盖，记录实际接口及日期范围。个人工具样本和隔离夹具分开报。更改钉钉后台或扩大权限须另有授权。

实现入口 `api/src/payroll/payroll-attendance-sync.service.ts`、`PayrollAttendanceView.vue`、`PayrollAttendanceSyncPanel.vue`。

## 三、逐人历史实付对账与首月签收

**依赖**　任务一的核定范围、任务二的已封账考勤，以及已审工资标准、人工绩效、扣缴规则和累计期初。历史实际数据由授权经办依据财务确认范围在受控入口维护。

- [x] 按发薪公司、工资归属月、员工和核算版本保存历史对照。至少能查系统计算的税后实发、财务实付、差额、实际发放日期和凭证引用。支持按原凭证区分多个日期或多笔发放，并核对实际个人社保、公积金和个税。区分待提供、经核实为零、已匹配和有差额。
- [x] 将财务事实和差异处理结论绑定到首月签收版本。缺事实、未解释差额、来源变化或已失效版本不得签收。允许符合已确认口径的差异带依据复核；原签收历史可追溯。经办、独立复核、审批均复用原配置。
- [x] 实测完整匹配、金额差异、实际日期不同、多人或多笔付款、缺失与明确零、修改来源导致旧签收失效、跨主体拒绝。验证对账不写正式实发、付款和累计台账。

实现入口 `payroll-readiness.service.ts`、`dto/payroll-readiness.dto.ts`、`PayrollReadinessPanel.vue` 和 `PayrollNetResults.vue`。由项目经理决定持久化方案并复核迁移影响。

## 四、最小版月度算薪看板

**并行实施**　先接已有实际状态，逐步接入前三项验收结果。每个发薪公司和工资归属月一张办理卡，复用原页面、审批与办理记录。

- [x] 显示发薪公司、归属月、用途、当前步骤、当前办理人、缺项及影响人数，提供一个明确的下一步入口并保留公司和月份。覆盖资料准备、考勤核对与封账、核算、复核审批、签收或实发登记。数据读取失败显示待核实，缺项按当月人数判断。
- [x] 实测 10 月历史对账、过去任意月份恢复办理、当月尚待考勤、退回复办、不同公司和月份不串、无权限账号不可见。全局工作台只提醒当前有权办理的人，不在看板和全局摘要中扩大金额可见范围。

实现入口 `web/src/router/routes.ts`、现有薪酬页面与 `api/src/workbench` 待办投影。看板使用真实状态，一处办理即更新相应步骤；生产经办、复核和审批人从现有配置读取，资料主管审核仍独立，不写死姓名或账号。

## 业务确认与验收顺序

1. 10 月实际发薪公司归属的核定依据和负责人。随后由 HR／财务在受控位置确认公司名称、适用人员/归属关系、生效日期和例外。
2. 10 月实际计薪日历、是否有不同班组、需读取并计薪的终审假勤，以及何时可以封账。
3. 财务历史实付、实际扣缴和累计期初的来源，分次发放与差异结论由谁核定。

逐项询问，只登记明确答复。资料不齐的真实动作保持待办理，独立代码和隔离验收继续推进。用户已确认本期个人绩效由 HR 填金额、主管审核，既有工资批次分工可配置，部门奖金等按原暂缓安排。

**集成顺序**　归属与名单 → 真实考勤与封账 → 逐人对账与签收。最小看板并行开发，最后在同一个隔离入口串验。项目经理确认工作区、分配任务、统一收证，回报任务级开发状态、提交、实际验证结果和业务阻断。真实 10 月签收由有权业务人员办理。

**交付状态**　四项代码已实现，已通过全量 API、受影响修补回归、构建及桌面/1024px/手机 18 项真实后端端到端；测试层级、复现命令和未核实事项见[本轮验收记录](../../acceptance/2026-11-29-payroll-october-preview.md)。固定本机入口为`http://localhost:5174/__october`，仅虚构资料。生产真实考勤与财务签收仍待业务资料核定；未合入main、未推送、未上线、未业务签收。
