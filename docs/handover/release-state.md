# 版本与发布差异 | 交接时快照

核对时间：2026-12-25 16:18（北京时间）。交接包 v1.0，不是产品升级。这里保留当时证据，不是下一次发布指令或实时监控。

最新限定发布：2026-12-28 [待审分页回执](../acceptance/2026-12-28-history-initialization-and-review-scroll.md)将Web更新至`9229e5a8`，API保留同期PDF结构修复`e18104d5`，数据库迁移未变。下表及以下较早段落均为历史快照，不能作为当前镜像版本；下一次发布仍需现场核对。

后续发布：2026-12-28 [离职提醒回执](../acceptance/2026-12-25-resignation-date-warning-release.md)将API限定更新至`a734f551`，Web保持`2ec9c15b`；下表API行是12月25日历史快照，不代表当前运行版本。主线对应功能为`cf0c7850`，迁移121项不变，真人HR办理待签收。

| 层次 | 证据 | 限制 |
| --- | --- | --- |
| 产品 | API、Web package.json 均 0.9.3 | 版本号不能代替 Git 提交 |
| 开发基线 | 原仓库 main、origin/main、实时远端均 2e7b19f4a0ee0068ec5d9a6a8a5bd368d457f9db | 源码快照，不含其他分支或未提交内容 |
| API | 只读检查 kayford-deploy-api-1：running，镜像 ID 前缀 1d9c98566d0f，正式标签提交 27ce054960f50e341b5baad5c411fa60e1de7e9f | [PDF 校验回执](../acceptance/2026-12-25-resume-pdf-validation-release.md)，对应主线 33c9c3b5 |
| Web | 只读检查 kayford-deploy-web-1：running，镜像 ID 前缀 6a571d77fdf1，正式标签提交 2ec9c15b9679fc1c71b50c88836f18df33e48c69 | [离职双日期回执](../acceptance/2026-12-25-resignation-two-dates-release.md)，对应主线 42ad9091、f4bd5045 |
| 业务验收 | 参看[待办](backlog.md)和各模块最近记录 | 本轮未查询正式库、登录网站、核验公网、迁移、备份或做真人业务签收 |

**为什么不能直接全量发布 main？** 源仓库按镜像标签的 Git 提交与交接基线执行目录级 git diff --stat：API 22 个文件，涉及登录、业务能力、任职生效日、目标和任务；Web 10 个文件，包括任务详情、列表、审核、写入结果核对及相关测试。数量包含测试，不等于缺陷数。两个历史发布分别选取了限定变更，不能按发布时间猜测其他功能也已上线。

发布提交与主线提交不一定同一条历史。下次先由集成负责人重新核对实际镜像、源码差异、服务、迁移和回滚条件，再圈定授权范围。历史资料中的域名亦有变迁：原 AGENTS.md 第 9 节有旧地址，较新回执记载 hrm.yoyoo.work；都不能当作测试地址。不得因这份说明改线上入口、回调或登录方式。
