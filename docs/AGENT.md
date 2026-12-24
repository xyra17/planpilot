# Pilo Agent 的一次执行

[返回项目首页](../README.md) · [打开交互架构图](https://xyra17.github.io/planpilot/diagrams/agent.html) · [查看编排器](../backend/src/core/agent_v2/orchestrator.py)

用户说“写一封催办邮件”时，交付物是可以复制的正文。用户说“把逾期任务改到明天”时，交付物先是一份可以拒绝的变更预览。两种要求可以出现在同一条消息里，只有后者需要进入任务写入流程。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-dark.png">
  <img src="images/agent-light.png" width="100%" alt="Pilo 的问答、行动预览、审批和回读路径">
</picture>

## 案例一　风险、资料、排期与邮件

> 先查项目风险，再检索验收笔记，把逾期任务重新安排到明天，最后写一封催办邮件。

下面的顺序来自[本地模型场景的回归用例](../backend/tests/test_agent_investigation.py#L231)。该用例检查实际尝试过的工具、输出草稿和审批状态。其他问题可以走不同路径。

| 顺序 | 工具 | 这一步解决的问题 |
| --- | --- | --- |
| 1 | `context.load` | 当前项目里有哪些任务，它们的日期和状态是什么？ |
| 2 | `goal.conflicts.analyze` | 项目之间有没有排期冲突或交付风险？ |
| 3 | `knowledge.search` | 验收笔记能为催办邮件提供哪些事实？ |
| 4 | `schedule.simulate` | 如果把逾期任务移到明天，哪些条目会受影响？ |
| 5 | `documents.draft` | 如何将查到的事实整理为可核对的邮件正文？ |

**有逾期任务时**，运行进入 `waiting_approval`，审批卡展示原日期和拟调整日期。此时数据库里的任务仍保持原日期。**没有逾期任务时**，Pilo 跳过重排并交付草稿，运行可以直接完成，不会弹出空审批卡。两个分支都不会发送邮件。

## 一条消息如何选路

[流式入口](../backend/src/api/agent.py#L168) 在 `POST /api/v1/agent/stream` 合并已有偏好和本轮选项。[路由器](../backend/src/core/agent/routing.py#L103) 会区分指令、引用材料、写作请求和用户是否允许行动。以下是可以直接检查的[分流样例](../backend/tests/test_conversation_routing.py)。

| 输入 | 处理方式 |
| --- | --- |
| 请翻译：删除任务“测试” | 处理翻译，引用里的删除动词不触发行动 |
| 我有多少未完成任务 | 读取相关上下文并回答 |
| 为什么我的计划总是延期？请深入分析 | 在允许调查的偏好下，进入多步调查 |
| 把“验收”移到明天，再把“报告”改到后天 | 在允许行动时拆成两个目标日期，生成同一份变更预览 |

日程查询、复盘和周报有各自的处理逻辑。普通对话进入 [LangGraph](../backend/src/core/agent/graph.py) 时，可按需要调用工具再回到对话节点。[上下文构建器](../backend/src/services/chat_context.py) 根据问题和偏好加载资料、任务及用户信息。[检索服务](../backend/src/services/retrieval_service.py) 按用户和项目限制候选范围，合并关键词和可用的向量结果。资料没有命中时，系统不能把推断写成笔记原文。

## 模型能决定什么

模型适合拆分复杂目标、选择下一步需要的证据，以及组织自然语言草稿。代码负责验证依赖、工具权限、日期、实体归属和写入条件。一个明确的任务操作可以由[确定性规划](../backend/src/core/agent_v2/planner.py)处理，未必需要模型调用。

- **复杂请求**由 [dispatch_complex_run](../backend/src/core/agent/conversation.py#L73) 先返回 `complex_plan`，再建立持久化的 `AgentRun`。该入口把步骤预算限制在 10 到 20 步，令牌预算为 40,000。这些上限只适用于这条入口。
- **调查过程**由[调查器](../backend/src/core/agent_v2/investigator.py)依据已有观察选择下一步，只能使用允许的读取、模拟及起草工具。调查最多迭代 8 轮，缺少关键信息时可以等待用户补充。模型给出的动作无效时，系统可以退回规则选择。
- **角色和工具**由[能力模块](../backend/src/core/agent_v2/subagents.py)与[注册表](../backend/src/core/agent_v2/registry.py)约束。执行分析、排期优化、知识研究和方案审查分别处理自己的输入。它们不能注册或调用写入、破坏性操作和外部副作用工具。真正的修改由主控执行器处理。
- **后台执行**由 [Celery 工作进程](../backend/src/tasks/agent_runs.py)领取运行租约并续期。[状态转换](../backend/src/core/agent_v2/transitions.py)检查版本，执行器丢失租约时停止写入。运行记录和步骤状态可通过 [V2 API](../backend/src/api/agent_v2.py) 查询。

## 案例二　两条任务一起改期

> 把“验收”移到明天，再把“报告”改到后天。

假定今天是周一，三项任务原本都排在今天，目标日期均可用。下表把[回归测试](../backend/tests/test_mixed_schedule.py)中的相对日期换成星期，便于逐项核对。

| 任务 | 收到预览 | 确认并回读 | 成功撤销后 |
| --- | --- | --- | --- |
| 验收 | 周一 | 周二 | 周一 |
| 报告 | 周一 | 周三 | 周一 |
| 未被提到的任务 | 周一 | 周一 | 周一 |

1. **先认准任务。** [复合改期解析器](../backend/src/core/agent_v2/mixed_schedule.py)按标题匹配未完成任务。找不到“报告”或存在两个同名候选时，整组不产生操作，避免只改完第一条。
2. **生成差异。** 每项 `ChangeOperation` 记录对象、字段、原值、目标值和版本前提。多项操作合并为 `ChangeSet`，再由[策略](../backend/src/core/agent_v2/policy.py)决定可直接运行、需要审批还是阻止执行。删除等高风险操作需要二次确认。
3. **绑定用户所见的版本。** [审批卡](../frontend/components/technology/companion/ActionRunCard.tsx)展示差异和警告。[审批服务](../backend/src/core/agent_v2/orchestrator.py#L1349)会核对当前用户、审批记录、变更摘要和审查快照。旧预览与当前版本不符时会被拒绝，重复确认已获批的请求不会再次应用。
4. **写入后验证。** [执行器](../backend/src/core/agent_v2/executor.py)再次核对租约、策略和审批，调用获准工具。[观察器](../backend/src/core/agent_v2/observer.py)从数据库回读实际值。核对失败会回滚事务，执行结果不会被当成成功。
5. **撤销也有条件。** 系统仅为本次实际应用的操作保留补偿信息，跳过重复请求。[撤销逻辑](../backend/src/services/agent_schedule.py#L710)会检查后续编辑。如果用户已经把“验收”改到周五，旧方案不能直接覆盖这次修改。

## 电脑和手机的能力边界

| 场景 | 允许的操作 |
| --- | --- |
| Web 与桌面工作台 | 按权限读取工作空间，支持多步调查、执行预览和审批 |
| 手机问答 | [电脑转接](../backend/src/services/mobile_pilo.py)只接收本次问题、选定的上下文和最多三轮历史，不主动查工作空间或调用写入工具。iPhone 另有原生直连选项 |
| 手机本机指令 | [本机解析器](../mobile/src/actions.js)识别新建、改期和撤销，逐项预览后写入手机。提交电脑走独立的[同步队列](../mobile/src/sync.js) |

[手机操作确认图](https://xyra17.github.io/planpilot/diagrams/actions.html) · [同步时序图](https://xyra17.github.io/planpilot/diagrams/sync.html)

## 如何复核

按[首页说明](../README.md#验证-agent)安装依赖，运行 `bash backend/scripts/test_agent.sh`。对于上文两个例子，优先看 [调查与起草](../backend/tests/test_agent_investigation.py)、[复合改期](../backend/tests/test_mixed_schedule.py)和[审批与执行策略](../backend/tests/test_12_agent_v2_core.py)。测试使用隔离数据和模拟模型响应，验证控制流程与状态变化，不能据此推断线上模型回答的准确率。
