# 产品与页面设计 | 一次办理的验收标准

先读[业务列表页面标准](../ui/business-list-page-standard.md)。权威样式来自 [theme.css](../../web/src/styles/theme.css) 和 [公共组件](../../web/src/components/common/)，不要在新页复制一套字号、间距、行高或抽屉宽度。模板只是起点，接口与权限以当前源码为准。

**设计前回答五句话：** 当前角色是谁，屏幕上的业务对象是什么，现在缺什么，唯一主要动作是什么，成功交给谁。无法核实下一办理人时显示节点或待核状态，不猜姓名。用户给的参考图不是已上线功能证明。

| 结构 | 适用 | 先查 |
| --- | --- | --- |
| record | 维护类台账，保留筛选与页码，普通详情 standard、复杂编辑 wide | [通用列表](../../web/src/components/common/business-list/BusinessListPage.vue)、[抽屉](../../web/src/components/common/business-list/BusinessDetailDrawer.vue) |
| workflow | 有办理节点的队列，详情用路由承载，返回原单、手机全屏 | [部门复核](../../web/src/views/task/DepartmentReviewListView.vue)、[路由定义](../../web/src/router/routes.ts) |
| split-master | 先定范围再选对象，手机独立选择范围 | [分栏布局](../../web/src/components/common/business-list/SplitListLayout.vue) |
| 专用布局 | 工作台、报表、校准等多面板场景 | 复用合适的局部组件，别改成通用列表 |

**反例与改法：** 同页两个相同标题 → 保留顶栏；“确定” → “重新提交绩效关系”；加载失败显示“暂无待办” → 明示暂时读不到并给原位重试；提交成功后刷新失败 → 告知已提交、只重试读取。不要把失败提示和下一步塞进长段说明。

## 开发获准后的演练

1. 改前记同角色、同虚构样本的点击次数、查找或滚动距离；改后至少对照一项，不为减点击取消确认。
2. 桌面 1440×900、窄屏 1024×768、手机 390×844，覆盖长文本、空态、固定操作区、表单焦点、返回和滚动。PC 表格与手机卡片使用同一状态、权限和数据来源。
3. 受控失败 → 保留可编辑输入 → 修正或刷新 → 真正保存成功 → 返回后计数更新。另测 403、409、双击、取消、失效深链。已失去资格时禁止提交，不能借恢复草稿越权。
4. 按[页面技能](../../.codebuddy/skills/hrm-business-page-builder/SKILL.md)与[验收清单](../../.codebuddy/skills/hrm-business-page-builder/references/acceptance-checklist.md)收口。截图只用虚构资料，标出是静态、模拟还是隔离真后端。没有测到就写未测。
