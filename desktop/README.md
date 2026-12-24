# PlanPilot Desktop

PlanPilot Desktop 是共享工作台的桌面客户端。默认连接 Web 使用的同一套 API 和 PostgreSQL 事实源，不再启动第二套 Docker、PostgreSQL 或 Redis。

## 当前能力

- 默认打开 `http://127.0.0.1:3000/login`；正式发行可用 `PLANPILOT_CLOUD_URL` 锁定 HTTPS 工作台地址。
- Web 与 Desktop 使用同一账号、目标、计划、资料、笔记、Pilo 会话和掌握证据。
- 本机工作记录可录音或导入音视频，复用此 Mac 上已有的 Apple Silicon Whisper 转写组件。转写完成后可校对、用本机 Ollama 整理纪要，再写入工作记录。
- 对话和知识检索的模型通过工作台「设置 → AI 模型」进入管理员配置。仅本机模式关闭对云端生成模型的调用。
- 本地 Embedding 模型未配置、文件缺失或路径无效时，启动台显示黄色提示并跳过该服务，继续启动前端、API、Worker 和数据库等核心服务；知识库回退到关键词检索。原模型配置保留，模型恢复后再次启动即可启用。若另配远程 Embedding 地址，则继续使用该服务。
- Desktop 只安装 PlanPilot 签名模型清单中的官方 Qwen MLX 4-bit 快照；下载固定到 Hugging Face commit，并逐文件校验大小与 SHA-256。
- Apple Silicon Mac 可检测、启动、停止并健康检查本机 `mlx-lm` 服务；`ready` 仅表示所选模型被本机服务正确公布。
- 可选择目录并准备本机私密空间的加密标识、资料、索引和备份目录。

当前本地 MLX 服务尚未接入 Pilo 推理路由；运行时状态会始终明确返回 `piloConnected: false`。私密空间尚未接通目标、任务、笔记、向量索引和对话的本地 CRUD，因此产品界面不会伪装成可进入的完整私密工作台。

## 开发

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

桌面端依赖可访问的 PlanPilot Web。共享开发环境先在仓库根目录运行 `./start.sh`，完成首次配置。开发版默认从当前源码位置定位仓库。如从独立安装目录管理 Docker 服务，可用 `PLANPILOT_PROJECT_ROOT` 指向仓库根目录。

本地模型运行要求 Apple Silicon Mac 和 `mlx-lm`。Desktop 会检查常见 Conda、Miniforge、Homebrew 与 uv tool 路径；也可用 `PLANPILOT_MLX_PYTHON=/absolute/path/to/python` 指定解释器，但不会静默安装 Python 包。

## 打包

```bash
pnpm pack:mac
pnpm dist:mac
```

- 默认窗口：1190 × 660 px
- 最小窗口：1024 × 600 px
- macOS 目录包：`dist/mac-*/PlanPilot.app`
- DMG/ZIP：`dist/PlanPilot-*.dmg` / `dist/PlanPilot-*.zip`

## 安全边界

- 会话使用独立的 `persist:planpilot-cloud` partition。
- 禁用 Node integration，开启 context isolation、sandbox、web security。
- 默认拒绝相机、麦克风、地理位置等权限请求。用户从本机工作记录主动开始录音时，单独请求麦克风权限。
- 应用内导航限制在配置的工作台 origin；外部 HTTPS 链接交给系统浏览器。
- 模型目录使用代码内钉住的 Ed25519 公钥验签；未知签名密钥、浮动 revision、未知仓库、越界路径、大小或 SHA-256 不匹配都会拒绝安装。
- 手动放入模型目录的文件没有受信安装凭据，不能被选择或启动。
- 私密空间标识使用 macOS 系统安全存储加密；完整本地数据加密方案仍未交付。
- 当前是未签名内部 Beta。对外发布需要 Apple Developer ID、notarization、自动更新签名和正式 HTTPS 服务。

## Mac 本机独立版

在 Apple Silicon Mac 上执行 `pnpm pack:local`。构建需要 Node 22、已安装依赖的 frontend 与桌面工程、由 uv 管理的 Python 3.11 及 backend/.venv、Homebrew 的 pgvector（含 PostgreSQL 17 扩展）、Redis、FFmpeg 与 openssl@3。构建脚本下载固定版本和校验值的 PostgreSQL，使用本地临时签名。产物为 `dist/standalone/mac-arm64/PlanPilot.app`，适用于本机测试，未公证。

双击进入单用户工作台。无需运行 Docker 或启动开发服务器。应用内置 Next.js、Python API、PostgreSQL 17、pgvector、Redis、Celery worker 和 beat，使用 127.0.0.1 的 38472–38475 端口。使用 ⌘Q 退出应用并关闭服务。关闭窗口仍允许使用全局快捷键。端口占用时禁止接管已有服务。

本机账户跟随当前 macOS 用户，启动时自动进入。应用内退出账号不会锁住本机数据，重新启动会恢复本机身份。数据保存在 `~/Library/Application Support/PlanPilotLocal/Workspace`，与共享版隔离。可从应用菜单打开本机数据目录。备份前先完整退出应用，再复制整个目录并妥善保管其中的密钥。不要将 Docker 数据目录直接覆盖到此目录。

默认使用外部 Ollama 的 qwen3:14b 与 qwen3-embedding:0.6b。未内置模型权重、转写插件或 API 密钥。共享版仍使用原有的 pack:mac 和 dist:mac 命令。
