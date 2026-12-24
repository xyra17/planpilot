# PlanPilot 1.7.0 · Build 22 · iPhone

从 Git 克隆后，先在 `mobile/` 运行 `npm ci` 和 `npm run ios` 生成应用资源。首次编译需联网下载 Capacitor 7.4.3。保留 `debug.xcconfig` 和 `CapApp-SPM`。主应用和扩展使用同一开发团队，按需配置各自的 Bundle ID、描述文件和共享钥匙串访问组。

轻点右上角调色盘即可切换五款主题。「Pilo 月湾」和「晨雾庭院」各有四幅场景可选。场景、动效强度和主题仅保存在本机。标题以时间和空格开头的任务（如「10:00 产品评审」）会按时间显示。

## 在自己的 iPhone 上运行

1. 在 Mac 上安装完整 Xcode 并打开一次，按提示完成 iOS 平台组件安装。在 Xcode 设置里的 Apple Accounts 登录自己的 Apple 账户。
2. 打开 App/App.xcodeproj，选择 App 目标的 Signing & Capabilities，勾选 Automatically manage signing，在 Team 选择个人团队或已有团队。如标识符不可用，将 Bundle Identifier 改为属于自己的唯一值，并在后续升级中保留它。
3. 将 iPhone 接到 Mac 并解锁，按系统提示信任电脑。如果系统提示需要开发者模式，按手机上的说明处理。选择自己的 iPhone 作为运行设备，按 ⌘R 编译安装。
4. 首次启动先在离线状态下创建任务和记录，重开确认仍在。要同步，请让两台设备加入同一可信局域网。电脑上打开「设置 → 空间与设备 → 配对手机」，手机点右上角的云朵图标或「离线使用」后扫描二维码并核对地址。按需允许本地网络和相机权限，也可手填配对码。

个人团队签名有有效期，更新时请保持原团队与标识符，不要先卸载有未同步内容的应用。个人团队说明见 [Apple 官方文档](https://developer.apple.com/help/account/basics/about-your-developer-account)。

工程包内不含开发者证书、Apple 账户或工作数据。未签名工程不能直接在 iPhone 上安装。
