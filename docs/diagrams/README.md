# PlanPilot 交互图

[在线图集](https://xyra17.github.io/planpilot/) · [Agent 设计](../AGENT.md) · [Archify 许可证](ARCHIFY-LICENSE.txt)

下载 HTML 后可直接在浏览器中打开。JSON 是可编辑的图源。GitHub 文件浏览器只显示 HTML 源码，在线交互请使用下方链接。

| 名称 | 类型 | 图源 | 检查 |
| --- | --- | --- | --- |
| [Pilo Agent](https://xyra17.github.io/planpilot/diagrams/agent.html) | architecture | [agent.json](agent.json) | 9/9 |
| [系统架构](https://xyra17.github.io/planpilot/diagrams/architecture.html) | architecture | [architecture.json](architecture.json) | 9/9 |
| [离线同步](https://xyra17.github.io/planpilot/diagrams/sync.html) | sequence | [sync.json](sync.json) | 9/9 |
| [手机确认](https://xyra17.github.io/planpilot/diagrams/actions.html) | workflow | [actions.json](actions.json) | 9/9 |

四张图均通过 Archify Showcase 校验，构图错误和警告均为 0。检查了 1440 × 900、1600 × 1000、1920 × 1080 和 2048 × 1320 四种桌面尺寸的页面边界，并人工查看了明暗主题截图。

使用 [SHA256SUMS](SHA256SUMS) 核对图源与交互文件。在本目录下运行 `shasum -a 256 -c SHA256SUMS`，Linux 可用 `sha256sum -c SHA256SUMS`。

如需更新，请安装 [Archify](https://github.com/tt-a1i/archify)，在工具目录执行以下命令。将 `D` 设为本目录的绝对路径。

```bash
node bin/archify.mjs validate architecture "$D/agent.json" --quality showcase --json
node bin/archify.mjs deliver architecture "$D/agent.json" "$D/agent.html" --quality showcase --json
node bin/archify.mjs visual-check "$D/agent.html" --json
```

重新生成后请核对导出图、更新校验清单，避免将本机截图检查产生的临时文件提交。
