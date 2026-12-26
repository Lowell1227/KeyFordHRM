---
name: hrm-handoff
description: 接手已有 HRM 项目、核实开发和发布差异、整理只读业务路径或向其他 AI 回交单个需求时使用。
---

# HRM 交接

1. 读根目录 AGENTS.md、docs/project-memory.md 和 docs/handover/README.md。先复述本次允许做什么、不能做什么。初次按 docs/handover/first-session.md 只读办理。
2. 按 docs/handover/environment.md 核对原仓库、工作树、当前分支与 main 的差异。不得对其他工作树执行写命令。现场读不到则说明。
3. 从 docs/handover/product-map.md 选角色与一条业务路径，核对 docs/modules/、界面、API、服务授权、审计和最近测试。区分缺功能、流程断点、文档过期和未验收；同一问题只记一次。
4. 输出：结论、证据位置、当前状态、下一动作及负责人、待决口径。想开发时先拿到具体任务范围；不修改业务规则或预览归属。
5. 回交用 docs/handover/prompts.md 的格式，清点批准的文件、基线、候选提交、已跑/未跑测试和待验收点。不要把用户授予一位负责人的发布、钉钉或生产权限转交给另一位。
