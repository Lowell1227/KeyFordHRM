# 招聘收件箱分类 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 简历分类后再增量接入收件箱，原信不变、旧信不回读。
**Architecture:** 复用现有只读IMAP、收件去重/租约、入库及审计。独立元数据待确认表避免无关邮件进入人才与岗位待办；人工纠正后受控获取单封并沿既有入件链处理。
**Tech Stack:** NestJS / Prisma / PostgreSQL / Vue / Element Plus，沿用依赖。
**Spec:** docs/superpowers/specs/2026-12-03-recruitment-inbox-design.md

## Global Constraints
- 当前分支基线7463e90d，工作区已有两项生成声明改动保留排除。
- 严格档：数据模型和收信范围变化，验证全量API、关键集成和PC/手机。
- 生产版本先核实；本轮不借旧授权发布，不更改真实邮箱直至分类代码已获准上线。

## Review Focus
- 未知渠道和混合信号不静默丢弃；其他邮件可纠正，不留无关正文/附件。
- 日期与UID同时限制历史；目录变化必须独立游标，不能静默从旧范围继续。
- 纠正并发、上传失败和来源消失可重试，不重复入件。
- 普通查看/面试官不能访问原邮件；分类理由不得冒称平台来源已核实。
- 分页、失败保留状态，手机无横向溢出。

### Task 1: 分类与只读接入
- [x] 为本地分类、INBOX元数据预筛、起点/游标和单封重取编写失败测试并运行。
- [x] 修改 recruitment-alimail-adapter / recruitment-mail-gateway；新增 recruitment-mail-classification.ts。
- [x] 针对性测试转绿；保持指定目录兼容、不新增第三方调用。

### Task 2: 待确认、纠正与安全切换
- [x] 为去重、权限、纠正和切换起点编写失败测试；复用已覆盖上传失败重试的原收件测试。
- [x] 新增元数据模型及迁移，复用RecruitmentIntakesService和审计；扩展配置维护切换动作。
- [x] 运行相关测试、构建及隔离数据库集成。

### Task 3: 简约页面与验证
- [x] 增加直接覆盖待确认/其他邮件纠正的Playwright用例，先观察失败。
- [x] 沿用BusinessListPage，补分类小组件、API类型和收信结果；不另建复杂管理台。
- [x] Web检查/构建、PC/手机页面；全量API最终验证；独立复核。
- [x] 固定本线程已有预览http://127.0.0.1:25236/recruitment/intakes，记录已实现/提交/上线/业务验收。

## 执行记录
- 2026-12-03：采用writing-plans、executing-plans、TDD及hrm-business-page-builder；用户已明确要求依已批准方案执行，直接实施，不重复索取方案确认。
- 决定：5173由其他工作树使用，沿用本线程25236、3096和带purpose标签的fictional数据库；不动其他预览、正式栈或旧演练资料。
- 独立复核四项修复：切换时间按IMAP秒精度与UID基线双重校验；仅链接通知待确认；尾页操作后恢复有效页；已选INBOX重选不重置起点。均有RED→GREEN证据。
- API全量309套6279项通过；三项复核模块最终集中验证另记日志。API构建、Web类型和构建通过；10项UI回归和1条实际隔离后端链路通过，三尺寸截图已检查。
- 限制：邮件来源为测试bootstrap注入的虚构来源，不代表真实阿里邮件、AI分类准确率或业务签收。分类不自动外发正文给AI，人工确认后仍沿用原“解析简历”。
- 预览恢复：首次测试bootstrap因沿用环境没有HRM_PREVIEW变量触发保护断言，改为校验非生产环境、外部开关及精确数据库/角色；同环境恢复API，保留旧库和密钥，临时Vite恢复钩子已撤销，vite.config无差异。原生Prisma引擎文件被旧虚构预览父进程占用，生成元数据后DLL重命名EPERM；保留同版本引擎，schema缓存同步，实际新模型PG集成和全量API已通过，未停止旧库或更换加密密钥。
- 开发结束时未动生产；随后用户本轮明确授权上线并切换HR收件箱，已发布90062404至正式API/Web并应用HR邮箱版本3。
- 切换点北京时间2026-12-03 12:27:56、UID基线14179，真实只读新邮件检查0封；原信/历史/其他邮箱/原读取进度不变。生产数据库备份恢复及迁移演练完成、103迁移/0未完成，30 HTTP及8组线上页面只读检查通过。
- 代码已提交/已推送/已上线，实际新简历核对与入库待业务验收。详见本批交付记录，不把技术接通和空新邮件检查说成真实简历准确率验收。
