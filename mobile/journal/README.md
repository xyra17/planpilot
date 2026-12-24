# PlanPilot · 紫棠折页与暮光之隙

用浏览器打开 index.html。可切换图层、点取色值、查看排版参数或对照两张原页截图。演示只使用示例记录，重载会恢复原样。系统开启减弱动态效果时停用折角放大和光点呼吸。

## 复用记录组件

在独立页面中按以下顺序引入文件。保留 assets 目录与 CSS 的相对位置。journal.js 已包含渲染组件和所用的 Lucide 图标，无需安装依赖。

```html
<link rel="stylesheet" href="base.css">
<link rel="stylesheet" href="journal.css">
<section class="journal-sample" data-style="ink" data-motion="immersive">
  <div class="library">
    <header style="height: 180px"><div class="scenery"></div></header>
    <div id="list" style="margin:0 22px"></div>
  </div>
</section>
<script src="journal.js"></script>
<script>
  const sample = document.querySelector('.journal-sample')
  const notes = [{ id:'a', title:'设计评审', body:'梳理本周反馈。', date:'2026-12-16' }]
  document.querySelector('#list').innerHTML = PlanPilotJournal.journalEntries(notes, {
    theme: sample.dataset.style
  })
</script>
```

将 data-style 改为 paper 即可改用纸张。动态切换时请同步重新渲染记录。组件仅输出 HTML，宿主自行处理 data-note 和 data-from-note 点击事件。日期使用 YYYY-MM-DD，关联项目可传入 projects 对象，键为记录的 goal，值含 kind 为 goal 及 title 字段。两个主题的全局导航修饰规则依赖原应用的底部导航结构。独立示例只包含记录列表。

## 材质与动效

- 纸张用 grain.svg 叠加纸面渐变，装订线距左边缘 13 px。--journal-grain、--journal-binding、--journal-rule、--journal-leading、--journal-fold 分别控制纸纹、装订线、横线、行距、折角。按压时折角在 240 ms 内放大到 1.4 倍。
- 暮光用 dusk.webp 配合下缘渐隐。--scene、--journal-saturation、--journal-track、--journal-light、--journal-halo 分别控制背景、饱和度、纵线、光点、光晕。沉浸模式下节点每 2.8 秒明暗交替。将 data-motion 设为 minimal 可关闭动效。
- --paper、--ink、--accent、--muted 分别控制底色、标题、强调色、辅助文字。优先使用系统宋体，未安装时回退到 serif。
