# PlanPilot Mobile

[在线体验](https://xyra17.github.io/planpilot/mobile.html) · [手机任务确认图](https://xyra17.github.io/planpilot/diagrams/actions.html) · [离线同步时序](https://xyra17.github.io/planpilot/diagrams/sync.html) · [返回项目首页](../README.md)

![今日、项目和记录](../docs/images/mobile.png)

在「今日」选择日期、调整日程，在「项目」查看任务和相关记录，也可以从一条记录创建待办。手机把工作内容、外观和未同步修改保存在 IndexedDB。卸载或清除应用数据前，请先确认需要保留的内容已在电脑端可见。

## 从源码体验

使用 Node.js 22，在本目录运行以下命令。

```bash
npm ci
npm run build
node preview-demo.cjs
```

在浏览器中打开 `preview/PlanPilot-preview.html`。演示使用内存数据，刷新后重置，不进行设备配对或模型调用。要在本机测试真实离线存储，可运行 `python3 -m http.server 8080 --bind 127.0.0.1 --directory www`，然后打开 [本地应用](http://127.0.0.1:8080)。

## 原生工程

- **iOS** 使用 Xcode 和 Swift Package Manager。在本目录运行 `npm run ios`，再打开 `ios/App/App.xcodeproj`。版本为 1.7.0（Build 22），主应用、分享扩展和小组件需分别配置签名。详见 [iPhone 工程说明](ios/README.md)。
- **Android** 需要 JDK 21 与 Android SDK 36。保留原生工程的 1.6.6（versionCode 14）版本标识。与 iOS 共用当前网页源码，各平台原生功能不同。执行下方命令生成调试包。

```bash
npm run build
npx cap sync android
cd android
./gradlew :app:assembleDebug
```

调试包输出到 `android/app/build/outputs/apk/debug/app-debug.apk`。签名密钥、描述文件和安装包均不提交到源码库。

## 问问 Pilo

文字问答可以使用本次选中的日程、项目或记录摘要。发送前可查看或移除引用。iPhone 直连可将用户自己的密钥保存在钥匙串。通过电脑转接时需要设备在线，选择仅本地后会限制云端调用。请求失败不会自动切换到另一种模型。

本机任务指令和模型问答分开处理。试试「添加任务：明天下午三点核对报价；下周三上午九点半产品评审」。预览时能单独调整标题、日期及勾选范围。输入「撤销」后仍需核对并确认，任务已被修改时会提示重新预览。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/images/actions-dark.png">
  <img src="../docs/images/actions-light.png" width="100%" alt="手机端识别任务、预览、确认、冲突检查与保存流程">
</picture>

## 同步到 Mac 独立版

1. 手机和 Mac 加入同一可信局域网。打开 Mac 独立版的「设置 → 空间与设备 → 配对手机」。
2. 在手机上点云朵图标或「离线使用」，扫码或手动填写。核对地址后点「配对并同步」。一次性配对码有效期为三分钟。
3. 手机优先提交项目变更，再处理相关任务和记录。同步服务按操作编号识别重试，并依据已知版本返回差量。两端同时改过的条目会等待你选择「保留手机副本」或「使用电脑版本」。
4. 解除配对不会抹去本机内容。电脑端可以撤销设备权限，但不能删除手机上已下载的数据。请勿把局域网同步端口转发到公网。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/images/sync-dark.png">
  <img src="../docs/images/sync-light.png" width="100%" alt="从离线任务到加密写入、返回回执和增量拉取">
</picture>

## 回归测试

安装 Chrome 并运行 `npx playwright install webkit`，再按需执行以下命令。

| 命令 | 检查内容 |
| --- | --- |
| `npm test`、`npm run test:iphone` | 日历、手势、持久化、布局与安全区 |
| `npm run test:pilo` | 引用授权、取消、失败、配对和同步队列 |
| `npm run build && node upgrade-check.cjs && node device-check.cjs` | 任务预览及模拟的录音、OCR、分享、提醒与小组件隐私 |
| `node preview-demo.cjs && node preview-demo-test.cjs` | 离线演示、刷新重置和网络隔离 |
| `npm run test:library && npm run test:journal` | 主题、记录编辑和[样式示例](journal/README.md) |

浏览器测试使用模拟数据及原生桥接替身。相机、通知、签名安装、设备间通信和小组件仍需真机验证。
