# PlanPilot · 个人工作台

[![PlanPilot 桌面工作台与手机 App，两端都有「完成调研报告初稿」这项任务，今天的 5 项任务已完成 2 项。](docs/images/cover.png)](https://xyra17.github.io/planpilot/)

PlanPilot 把每天的安排和手头的项目放在一起。在电脑上给报告留出 45 分钟，出门后打开手机，就能接着看今天还有哪几件事。手机和 Mac 独立版配对后，可以在同一局域网里同步。

上次访谈里客户最在意什么？还有谁没回消息？打开「客户调研报告」，从任务清单就能翻到访谈纪要和跟进记录。到周五，让 AI 助手 Pilo 帮你把这些进展写成周报。

[浏览工作台](https://xyra17.github.io/planpilot/)　·　[试用手机 App](https://xyra17.github.io/planpilot/mobile.html)　·　[看看 Pilo 怎么帮忙](#pilo-能帮你做什么)　·　[快速启动](#快速启动)

<sub>桌面截图来自 macOS 版 PlanPilot。封面上的手机画面来自 iOS 模拟器，使用同一组测试数据。点击封面可浏览各个页面。</sub>

<details>
<summary><strong>商用限制｜原项目及修改版</strong></summary>

**未经权利人事先书面授权，不得将 PlanPilot 原项目或修改版用于商业目的。**

换个名字、改动界面或增删功能后再出售，同样需要授权。把其中的原创代码或素材用在商业产品里，或基于项目提供收费的定制、部署和托管服务，也在限制范围内。

第三方内容按各自的许可条款使用。详见[商用限制声明](LICENSE.md)。

</details>

## 从今天的安排到项目交付

### 下午两点，留 45 分钟写初稿

「今日工作」把不同项目的待办排到同一天。两点到两点四十五写初稿，三点再跟客户确认交付时间。刚收到的临时任务，先写个标题就能记下，等空下来再补日期和所属项目。

临时多了一场会，可以点「重新规划」，看看剩下的时间还能安排什么。选「均衡」可以在任务之间留点空，选「紧凑」则尽量利用空档。先看预览，排不下的任务会单独列出来。

[![今日工作，下午两点写调研报告，三点确认交付时间。右侧可以对照本周每天的任务用时。](docs/images/workspace.png)](https://xyra17.github.io/planpilot/)

[看看本周哪天最忙](https://xyra17.github.io/planpilot/#week) · [放大本周计划](docs/images/week.png)

### 初稿写完了，还在等谁回复？

在「任务跟进」里，把「写报告」拆成写初稿、复核数据、确认结论和提交报告。每一步都有自己的日期。点「排进今天」，选中的任务就会出现在今日工作里。

有些事得等别人。比如交付同事还没复核异常处理案例，你可以在「等待回复」里记下等谁、等什么，再定个跟进日期。下次打开这个项目，右边就能看到这条记录。对方回信后，点「已收到回复」就行。

[![客户调研报告的任务清单与跟进动态，右侧记录了等交付同事复核的案例](docs/images/project.png)](https://xyra17.github.io/planpilot/#project)

### 客户当时怎么说的？

打开事项里的「记录与资料」，访谈提纲和会后纪要都在这里。点开纪要，能看到三场访谈里客户最关心的是交付状态和异常处理。写报告时想核对当初问了哪些问题，再打开旁边的提纲就行。

登录后，在工作记录里点「提取待办」，勾选这次要做的事，确认后就能在「今日工作」里看到。用 Apple Silicon Mac 的桌面端，还可以在配置好本机转写工具后录音或导入音视频，校对文字，再整理成纪要。

[查看这份访谈纪要](https://xyra17.github.io/planpilot/#notes) · [放大工作记录](docs/images/notes.png)

[![工作资料按事项和个人文件夹归档，列表中可以看到每份资料关联的项目](docs/images/library.png)](https://xyra17.github.io/planpilot/#library)

## Pilo 能帮你做什么

打开「AI 助手」，在右上角的「本轮聚焦」选中客户调研报告。你可以从「理清下一步」开始，也可以直接问「访谈做完了，交付报告先做哪一步？」

[![Pilo AI 助手首页，包含本轮聚焦、会话管理、理清下一步、检查交付风险和起草周报](docs/images/assistant.png)](https://xyra17.github.io/planpilot/#assistant)

在[这段示例对话](docs/images/chat.png)里，Pilo 建议先写一页摘要，把客户最关心的交付状态和异常处理列出来，每条下面放一段访谈原文。还在等同事确认的案例，先标成待核实。收藏这段对话，下次就能从左侧接着聊。

周五写周报，可以从项目里点「起草本事项周报」。Pilo 会把本周做完的事、还在推进的工作、遇到的阻碍和下周计划整理成草稿。碰到一句拿不准的话，点草稿里的来源链接，就能回到对应的任务或纪要。核对完可以直接复制，也能导出 Markdown。

### 交付晚了三天，怎么跟进？

可以这样问 Pilo。

> 先查项目风险，再看看验收笔记。把逾期任务挪到明天，帮我写封催办邮件。

假设「确认验收范围」已经逾期。Pilo 会查项目里的任务和笔记，看看明天的安排，再把结果分开交给你。

- **邮件草稿**可以先拿去改，什么时候发、发给谁，由你决定。Pilo 不会代发。
- **改期预览**会列出任务名、原日期和新日期。你可以查看处理过程，修改方案或拒绝。点「确认执行」后，Pilo 会再读一次任务，检查日期有没有改对。

如果没有逾期任务，就只交付草稿，日程保持原样。你也可以直接说「只分析，先别改」，先看看哪里可能来不及。

[切换两种项目情况，看看结果有什么不同](https://xyra17.github.io/planpilot/#pilo)

<details>
<summary><strong>展开 Pilo Agent 的执行流程、审批与撤销机制</strong></summary>

在这个例子里，Pilo 先读取项目任务，检查冲突并检索验收资料，再模拟排期、起草邮件。调查工具只能读取、模拟和起草。引用材料里的指令不代表用户授权。

执行器只应用审批时看到的版本。确认前有人改过任务，旧预览会失效。写入后如果读到的日期与预期不符，事务会回滚。撤销前也会检查后续编辑，避免覆盖你刚做的调整。

<a href="https://xyra17.github.io/planpilot/diagrams/agent.html">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-dark.png">
  <img src="docs/images/agent-light.png" width="100%" alt="Pilo 的对话、调查、变更预览、审批、回读与撤销">
</picture>
</a>

[交互执行图](https://xyra17.github.io/planpilot/diagrams/agent.html) · [工具选择、失败案例与源码](docs/AGENT.md) · [调查与起草测试](backend/tests/test_agent_investigation.py)

</details>

## 离开电脑，手机上接着记

路上收到客户的回复，打开手机里的项目，先记下对方的原话，再从记录建一条待办。没网也能用。要一次安排几件事，可以在 Pilo 里分两行输入「添加任务：明天下午三点核对报价」和「下周三上午九点半产品评审」，逐条看看日期，只保存选中的任务。

<a href="https://xyra17.github.io/planpilot/mobile.html"><img src="docs/images/mobile.png" width="100%" alt="手机演示预览，依次为今日、项目和记录"></a>

<sub>上图是手机端示例数据预览。</sub>

手机 App 也能独立使用。和 Mac 同步时，如果两边都改过同一条记录，你可以用电脑版本，也可以另存一份手机副本。

[试用手机 App](https://xyra17.github.io/planpilot/mobile.html) 使用示例数据，刷新就能重来。演示不会连接你的工作台或调用模型。仓库提供 iOS 和 Android 源码，暂未发布签名安装包。

## 系统架构

<details>
<summary><strong>系统架构、源码目录与四张 Archify 交互图</strong></summary>

<a href="https://xyra17.github.io/planpilot/diagrams/architecture.html">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.png">
  <img src="docs/images/architecture-light.png" width="100%" alt="PlanPilot 的多端入口、FastAPI、PostgreSQL、Redis 与 Celery">
</picture>
</a>

| 目录 | 职责 |
| --- | --- |
| [frontend](frontend/) | Next.js 工作台、对话流、变更预览和审批卡片 |
| [backend](backend/) | FastAPI、LangGraph、Agent 执行器、PostgreSQL、pgvector 和 Celery |
| [desktop](desktop/) | Electron 桌面窗口、本机转写、备份及 Mac 独立版打包脚本 |
| [mobile](mobile/) | Capacitor、IndexedDB、iOS 扩展、Android 工程与同步队列 |
| [docs/diagrams](docs/diagrams/) | 四张 Archify 交互图、可编辑的 JSON 源文件及校验清单 |

[多端架构](https://xyra17.github.io/planpilot/diagrams/architecture.html) · [Agent 执行路径](https://xyra17.github.io/planpilot/diagrams/agent.html) · [离线同步时序](https://xyra17.github.io/planpilot/diagrams/sync.html) · [手机任务确认](https://xyra17.github.io/planpilot/diagrams/actions.html)

浏览器和 Electron 桌面端共用 Next.js 工作台。手机上的本机任务指令可以离线处理，模型问答和设备同步各自走独立的流程。详见 [桌面端说明](desktop/README.md) 和 [手机端说明](mobile/README.md)。

</details>

## 快速启动

<details>
<summary><strong>在电脑上启动 Web 工作台和后端</strong></summary>

安装带 Compose 的 Docker，启动 Docker 后执行以下命令。首次构建需要联网下载依赖及构建存储服务。

```bash
git clone https://github.com/xyra17/planpilot.git
cd planpilot
./start.sh
```

Windows 使用 PowerShell 运行 `./start.ps1`。向导会生成本地密钥。可以先选「暂不配置 AI」，打开 [本机工作台](http://localhost:3000/studio/work) 体验任务和记录。使用模型时再配置本地服务或自己的 API 密钥。停止服务运行 `./stop.sh` 或 `./stop.ps1`。

</details>

<details>
<summary><strong>构建桌面端、iOS 和 Android 应用</strong></summary>

使用 Node.js 22。共享桌面端连接上面启动的工作台。手机端可以单独构建。

```bash
# 在仓库根目录执行
(cd desktop && pnpm install --frozen-lockfile && pnpm dev)
# 在另一个终端从仓库根目录执行
(cd mobile && npm ci && npm run build && node preview-demo.cjs)
```

打开 `mobile/preview/PlanPilot-preview.html` 可离线体验。真机安装需要相应平台的开发工具和签名。手机配对需要开启 [Mac 独立版](desktop/README.md#mac-本机独立版) 的设备同步，普通 Docker 共享版不提供该入口。

[桌面端打包](desktop/README.md) · [iOS 与 Android 真机构建](mobile/README.md#原生工程)

</details>

<details>
<summary><strong>运行 Agent 测试</strong></summary>

### 验证 Agent

在 Python 3.12 虚拟环境中运行以下命令。脚本生成临时测试密钥，使用隔离测试数据库，测试覆盖路由、调查、审批、撤销和工作流边界。

```bash
cd backend
python -m pip install -r requirements.txt -r requirements-test.txt
bash scripts/test_agent.sh
```

</details>

请把密钥、签名材料、个人工作数据和备份留在本机。启用云模型前，先确认所选服务可以处理这次对话引用的内容。
