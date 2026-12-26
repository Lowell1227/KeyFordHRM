# 技术定位 | 先走一条请求

架构是模块化单体。先顺着一条业务请求找已有实现，不按页面数量拆服务，不重新建设审批或授权体系。

| 层次 | 从这里跟踪 | 检查要点 |
| --- | --- | --- |
| 浏览器 | [路由](../../web/src/router/routes.ts)、[导航](../../web/src/router/navigation.ts)、[页面](../../web/src/views/) | Vue 3 与 Element Plus；查入参、详情恢复、当前用户、生命周期和重复请求 |
| 接口层 | [请求模块](../../web/src/api/) → [服务入口](../../api/src/main.ts) → [模块注册](../../api/src/app.module.ts) | 检查 DTO、动作、失败分类、业务版本与后端响应；默认 API 前缀来自启动配置 |
| 授权 | [身份守卫](../../api/src/common/guards/jwt-auth.guard.ts)、[角色守卫](../../api/src/common/guards/roles.guard.ts)、[数据范围](../../api/src/common/services/data-scope.service.ts) | 还要核实业务服务内的公司、对象、当前办理人、原记录和版本；不能靠按钮鉴权 |
| 持久化 | [Prisma 模型](../../api/prisma/schema.prisma)、[迁移](../../api/prisma/migrations/) | PostgreSQL 事务、唯一约束、并发、审计和历史快照；迁移数不能代替库状态或恢复验证 |
| 服务依赖 | [文件存储](../../api/src/storage/)、[任务调度](../../api/src/scheduler/)、[通知](../../api/src/notifications/)、[钉钉](../../api/src/dingtalk/) | Redis、MinIO、调度、外部网络及凭据各自隔离；不能只换数据库或 Web 端口 |
| 证据 | [验证记录](../acceptance/)、[开发计划](../superpowers/plans/)、[任务卡](../templates/ai-development-task-card.md) | 准确区分代码、测试结果、正式入口及业务签收 |

## 读改动时

- 用同一角色、对象、前置状态和版本还原动作，再确认失败后能否安全恢复。提交响应丢失时先检查结果，不重复写入。
- 无权、业务校验、并发冲突、网络异常、保存后刷新失败不要合并成一个错误。对象失效或撤权必须阻止继续办理。
- 同一负责人控制基线与合入。先建文件归属表再并行；共享路由、鉴权、模型、迁移、公共组件和依赖锁文件只由指定负责人改。
- 安全、薪酬、权限等高风险任务的实现者不能自行签独立复核。不能使用指定角色时，列明缺口并请求独立复核，不能虚构专家结论。
