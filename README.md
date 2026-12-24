<p align="center"><img src="docs/images/cover.png" width="100%" alt="PlanPilot 个人工作台，支持 Web、桌面端、iOS 和 Android"></p>

<p align="center">
  <a href="https://xyra17.github.io/planpilot/mobile.html"><b>试用手机 App</b></a>　 · 　
  <a href="docs/AGENT.md"><b>深入了解 Pilo Agent</b></a>　 · 　
  <a href="https://xyra17.github.io/planpilot/"><b>交互架构图</b></a>　 · 　
  <a href="#快速启动">快速启动</a>
</p>

# PlanPilot

开完会，先在手机上记下要跟进的事。回到电脑前，打开项目就能接着看相关笔记和日程。要是几项任务撞在一起，可以让 Pilo 查查原因，给出改期建议。具体哪一项挪到哪一天，由你确认。

这个仓库收录了 Web 工作台、后端服务、Electron 桌面端，以及 iOS 和 Android 工程。想先看看用起来怎么样，可以直接打开[手机演示](https://xyra17.github.io/planpilot/mobile.html)，试着加一条待办，再把它改到明天。演示用的是示例数据，刷新就能重来。

## Pilo Agent 如何处理一条请求

> 先查项目风险，再检索验收笔记，把逾期任务重新安排到明天，最后写一封催办邮件。

这时你会拿到一封邮件草稿。如果项目里确实有逾期任务，Pilo 还会列出每项任务的原日期和建议日期。你可以先用草稿，暂时不动日程。要是没有任务逾期，Pilo 就跳过改期这一步。邮件始终由你自己发送。

| 阶段 | Agent 做什么 | 用户能核对什么 |
| --- | --- | --- |
| 确定范围 | 根据当前项目、操作偏好和本轮指令拆分步骤 | “只分析”或引用材料里的指令不会被当成改期授权 |
| 查证与模拟 | 读取任务、检查冲突、检索验收笔记，再模拟排期 | 找到了哪些风险，哪些任务确实逾期 |
| 交付草稿 | 生成催办邮件正文，单独列出每一项日期变更 | 无逾期任务时跳过重排，保留草稿，不发送邮件 |
| 审批与执行 | 只应用获批版本，写入后重新读取并核对 | 可以拒绝、修改预览，或在条件仍满足时撤销 |

<a href="https://xyra17.github.io/planpilot/diagrams/agent.html">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-dark.png">
  <img src="docs/images/agent-light.png" width="100%" alt="Pilo 的对话与行动分流、受控工具、变更集审查、用户确认、回读与撤销">
</picture>
</a>

[打开交互图](https://xyra17.github.io/planpilot/diagrams/agent.html) · [读实现与失败案例](docs/AGENT.md) · [查看对应测试](backend/tests/test_agent_investigation.py)

## 在电脑和手机上使用

**电脑工作台**把今天要做的事、预计用时、项目进展和工作记录放在一起。浏览器和 Electron 桌面端使用同一套 Next.js 界面。Apple Silicon Mac 还可以构建内置服务的独立版。

![使用访客示例数据的今日工作台](docs/images/workspace.png)

**手机 App** 可以离线使用。你能从记录里新建任务，也能按项目查看进度。与 Mac 独立版配对后，两台设备连上同一局域网就能同步。如果你在两边都改过同一条记录，手机会让你选用电脑上的版本，或者另存一份手机副本。

<a href="https://xyra17.github.io/planpilot/mobile.html"><img src="docs/images/mobile.png" width="100%" alt="手机示例界面，依次为今日、项目和记录"></a>

[在线试用手机界面](https://xyra17.github.io/planpilot/mobile.html) · [iOS 与 Android 构建说明](mobile/README.md) · [桌面端开发说明](desktop/README.md)

在线演示不会连接你的工作空间，也不会调用模型。仓库里提供了构建 App 所需的源码和说明，暂未发布签名安装包。

## 系统架构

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

## 快速启动

### Web 与后端

安装带 Compose 的 Docker，启动 Docker 后执行以下命令。首次构建需要联网下载依赖及构建存储服务。

```bash
git clone https://github.com/xyra17/planpilot.git
cd planpilot
./start.sh
```

Windows 使用 PowerShell 运行 `./start.ps1`。向导会生成本地密钥。可以先选「暂不配置 AI」，打开 [本机工作台](http://localhost:3000/studio/work) 体验任务和记录。使用模型时再配置本地服务或自己的 API 密钥。停止服务运行 `./stop.sh` 或 `./stop.ps1`。

### 桌面与手机

使用 Node.js 22。共享桌面端连接上面启动的工作台。手机端可以单独构建。

```bash
# 在仓库根目录执行
(cd desktop && pnpm install --frozen-lockfile && pnpm dev)
# 在另一个终端从仓库根目录执行
(cd mobile && npm ci && npm run build && node preview-demo.cjs)
```

打开 `mobile/preview/PlanPilot-preview.html` 可离线体验。真机安装需要相应平台的开发工具和签名。手机配对需要开启 [Mac 独立版](desktop/README.md#mac-本机独立版) 的设备同步，普通 Docker 共享版不提供该入口。

### 验证 Agent

在 Python 3.12 虚拟环境中运行以下命令。脚本生成临时测试密钥，使用隔离测试数据库，测试覆盖路由、调查、审批、撤销和工作流边界。

```bash
cd backend
python -m pip install -r requirements.txt -r requirements-test.txt
bash scripts/test_agent.sh
```

仓库提供源码和示例。请将真实密钥、签名材料、个人工作数据和备份留在本机。启用云模型前，请确认本次发送的上下文允许交给所选服务处理。
