# 开发目录和运行边界

## 一个仓库，多个工作树

- 本机 WorkBuddy 入口 `%USERPROFILE%\Documents\WorkBuddy\KeyFord-HRM` 是原 HRM 仓库的 Git worktree。入口分支 `workbuddy/entry` 只用于接手和只读评估，不作为集成或发布基线。分配开发时使用从核准的 `main` 建立的任务分支。
- Codex 与 WorkBuddy 共享 Git 对象、分支、远端和默认仓库配置，各工作树有自己的 HEAD、索引及工作文件。推送不是技术上禁用的，未经授权不得执行。不要在此修改远端、钩子或仓库配置，也不要自行复制项目或执行 git init。
- 不要打开上级目录或原工作树。未迁移会话、个人技能库、数据库、备份、登录状态和生产密钥。源库已有的文档和测试材料仍属内部资料，不是脱敏公开发行版。不上传整个项目、不索引个人文件，不把本机继承的 CLI、环境变量或 Docker 权限视为业务授权。
- 交接版只供静态阅读，未安装依赖、启动服务器、调度或配置连接器。AGENTS 和适配文件是工作约定，不是沙箱。不要以管理员或免确认模式运行。

## 初次打开：只读核对

在根目录用 PowerShell 分别执行，缺少命令时按缺口报告，不自动安装：

```powershell
git --no-optional-locks status --short --branch
git rev-parse --path-format=absolute --show-toplevel --git-common-dir
git worktree list
git rev-parse HEAD main origin/main
git rev-list --left-right --count main...HEAD
```

公共 Git 目录应与原 HRM 仓库一致（本机为 `%USERPROFILE%\Documents\Claude\KeyFord\HRM\.git`），工作树清单中须有当前根目录。归属不符就停下。原仓库首个工作目录未必检出 main，不要切换其分支。

最后一条命令左边是主线独有提交数，右边是当前分支独有提交数。初次建立入口时是 0 / 0。后续 main 前进不会自动改写本目录；只读接手可用 `git show main:AGENTS.md` 核对最新约定。不要为消除差异擅自重置、合并或丢弃改动。只读接手不联网，远端状态由集成负责人另核。

## 后续允许开发时

1. 集成负责人核对实际远端、基线差异、文件归属、可用资源和冲突。若主线前进，先协调更新，禁止自行覆盖或合入其他会话的提交。在已核准基线上为单个任务另开本地分支，保留交接资料。不要直接在 main 上开发。
2. Node 主版本按 [API 构建文件](../../api/Dockerfile)、[Web 构建文件](../../web/Dockerfile) 和 [CI](../../.github/workflows/e2e.yml) 核对，交接时为 20。API 和 Web 分别使用各自锁文件；核准包源、安装脚本和资源后在对应目录 `npm ci`。禁止复用原工作树 node_modules、复制真实 .env 或在正式容器内运行开发命令。
3. 先审查 [API 脚本](../../api/package.json) 和 [Web 脚本](../../web/package.json)。API 按需 `npm run prisma:generate`，定向 Jest 与 `npm run build`，登录授权、共享流程、数据模型等严格档补全量 API 与关键集成。Web 做 `npm run type-check` 或生产构建，并在批准环境做对应 Playwright。测试前先审读配置和数据准备脚本；API lint 会自动修改文件。禁止运行未核实数据库目标的命令。
4. [固定预览](../development-preview.md) 的 5173 有源码绑定与归属保护，5174 也不是本目录的备用位。**本次未分配任何端口或容器**。未明确移交前不要启动 preview.mjs、Compose、E2E、seed、迁移、任务队列或接管既有预览。另开环境需另行核定独立的回环端口、项目、卷、数据库、Redis、文件桶、虚构身份、回调和外部网络隔离。没有条件就列未测，不拿线上代替。
5. 交付仅包含分配的业务变更，列出提交、文件、验收与残余风险。由集成负责人在独立审查区接收本地提交或差异，校验基线，避免夹带交接目录。未获明确授权不推送、不合入、不部署。

## WorkBuddy 适配自检

[项目规则](../../.codebuddy/rules/hrm-handover.md) 指向同一份 AGENTS.md，避免另立口径。五个角色和两个技能只覆盖本项目，不设模型、全局插件、自动命令、密钥或工具免审批。角色文件能被看到不等于客户端已加载或真的调用。若未识别，手动指定本目录的 [角色](../../.codebuddy/agents/) 与 [技能](../../.codebuddy/skills/) 作为阅读参考；缺独立复核时不要自签。项目配置参考 [WorkBuddy 项目说明](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Project)。
