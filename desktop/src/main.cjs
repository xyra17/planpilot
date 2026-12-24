const { app, BrowserWindow, Menu, WebContentsView, dialog, globalShortcut, ipcMain, safeStorage, session, shell, systemPreferences } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { recommendCatalogModels, verifyModelCatalog } = require("./model-catalog.cjs");
const { discoverInstalledModels, installCatalogModel, verifyInstalledModel } = require("./model-installer.cjs");
const { MlxRuntimeAdapter } = require("./mlx-runtime.cjs");
const { createEncryptedBackup, restoreEncryptedBackup } = require("./private-space-backup.cjs");
const { desktopLoginUrl, isAllowedNavigation, isPlanPilotWebsiteUrl, normalizeCloudUrl } = require("./url-policy.cjs");
const { runImaAction } = require("./ima-client.cjs");
const { WorkspaceRuntimeManager } = require("./workspace-runtime.cjs");
const { isLocalWorkNotesUrl, organizeWorkTranscript, transcribeWorkAudio, workTranscriptionReady } = require("./work-transcription.cjs");

const localRoot = path.join(process.resourcesPath, "local");
const standalone = app.isPackaged && fs.existsSync(path.join(localRoot, "launch.py"));
let localRuntime;
if (standalone && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", path.join(app.getPath("appData"), "PlanPilotLocal"));
}
const environmentCloudUrl = standalone ? "" : process.env.PLANPILOT_CLOUD_URL?.trim() || "";
const DEFAULT_PRODUCT_URL = "http://127.0.0.1:3000/login";
const DEFAULT_WEBSITE_URL = "https://planpilot-website.planpilot-wxyra.workers.dev/";
const LEGACY_LOCAL_ORIGIN = "http://127.0.0.1:3310";
const SETUP_DEFAULT_HEIGHT = 520;
const SETUP_MIN_HEIGHT = 500;
const SETUP_MAX_HEIGHT = 760;
const MAC_TITLEBAR_HEIGHT = 18;
const MAC_WORKSPACE_CONTENT_INSET = 16;
const useMacTitlebar = process.platform === "darwin";
let mainWindow = null;
let mainContents = null;
let activeCloudUrl = "";
let quickCaptureWindow = null;
let quickWorkbenchWindow = null;
let quickWorkbenchHeight = 320;
const quickWorkbenchPath = "/quick-workbench";
const quickWorkbenchRoutes = new Map([
  ["today", "/studio/work#today-plan"],
  ["notes", "/studio/work/notes"],
  ["coach", "/studio/coach"],
]);
let pendingVerificationToken = verificationTokenFromProtocol(process.argv.find(isPlanPilotProtocol));
let modelCatalog = null;
let runtimeShutdownComplete = false;
const mlxRuntime = new MlxRuntimeAdapter();
let workspaceRuntime = null;
let workMicrophoneAllowedUntil = 0;
let workTranscriptionJob = null;

const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();

function isPlanPilotProtocol(value) {
  return String(value || "").startsWith("planpilot://");
}

function verificationTokenFromProtocol(value) {
  if (!isPlanPilotProtocol(value)) return "";
  try {
    const parsed = new URL(value);
    if (parsed.hostname !== "verify-email" || parsed.pathname !== "") return "";
    return parsed.searchParams.get("token")?.trim() || "";
  } catch {
    return "";
  }
}

function registerPlanPilotProtocol() {
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient("planpilot", process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient("planpilot");
  }
}

function configPath() {
  return path.join(app.getPath("userData"), "desktop-config.json");
}

function readStoredConfig() {
  if (standalone) return { cloudUrl: localRuntime?.url || "" };
  try {
    const stored = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    const cloudUrl = normalizeCloudUrl(stored.cloudUrl);
    return { cloudUrl: new URL(cloudUrl).origin === LEGACY_LOCAL_ORIGIN ? DEFAULT_PRODUCT_URL : cloudUrl };
  } catch {
    return { cloudUrl: DEFAULT_PRODUCT_URL };
  }
}

function writeStoredConfig(cloudUrl) {
  const normalized = normalizeCloudUrl(cloudUrl);
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), `${JSON.stringify({ cloudUrl: normalized }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return normalized;
}

function isWorkNotesFrame(event) {
  const frame = event.senderFrame;
  return event.sender === mainContents && Boolean(frame && !frame.parent && isLocalWorkNotesUrl(frame.url, activeCloudUrl));
}

function secureSession() {
  const cloudSession = session.fromPartition("persist:planpilot-cloud");
  const canUseMicrophone = (contents, permission, details) =>
    permission === "media" && contents === mainContents && details.isMainFrame
    && Date.now() < workMicrophoneAllowedUntil
    && isLocalWorkNotesUrl(details.requestingUrl ?? contents?.getURL(), activeCloudUrl);

  cloudSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(canUseMicrophone(contents, permission, details) && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio"));
  cloudSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    canUseMicrophone(contents, permission, details) && details.mediaType === "audio");
  return cloudSession;
}

function desktopPreferencesPath() {
  return path.join(app.getPath("userData"), "desktop-preferences.json");
}

function readDesktopPreferences() {
  try {
    return JSON.parse(fs.readFileSync(desktopPreferencesPath(), "utf8"));
  } catch {
    return { modelDirectory: "", selectedModel: "" };
  }
}

function writeDesktopPreferences(patch) {
  const next = { ...readDesktopPreferences(), ...patch };
  fs.mkdirSync(path.dirname(desktopPreferencesPath()), { recursive: true });
  fs.writeFileSync(desktopPreferencesPath(), `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return next;
}

function trustedModelCatalog() {
  modelCatalog ||= verifyModelCatalog();
  return modelCatalog;
}

function modelPreferencesResponse(preferences = readDesktopPreferences()) {
  const catalog = trustedModelCatalog();
  const models = discoverInstalledModels(preferences.modelDirectory, catalog);
  const selected = models.find((candidate) => candidate.path === preferences.selectedModel || candidate.id === preferences.selectedModelId);
  return {
    ...preferences,
    selectedModel: selected?.path || "",
    selectedModelId: selected?.id || "",
    models,
    catalogVersion: catalog.catalogVersion,
  };
}

function publicModelCatalog() {
  const catalog = trustedModelCatalog();
  const recommendation = recommendCatalogModels(catalog);
  return {
    schemaVersion: catalog.schemaVersion,
    catalogVersion: catalog.catalogVersion,
    issuedAt: catalog.issuedAt,
    runtime: catalog.runtime,
    device: recommendation.device,
    recommendedModelId: recommendation.recommendedModelId,
    reason: recommendation.reason,
    models: recommendation.models.map(({ files, ...model }) => ({
      ...model,
      artifactCount: files.length,
      sourceUrl: `https://huggingface.co/${model.repository}/tree/${model.revision}`,
    })),
  };
}

function installationId() {
  const preferences = readDesktopPreferences();
  if (preferences.installationId) return preferences.installationId;
  return writeDesktopPreferences({ installationId: crypto.randomUUID() }).installationId;
}

function desktopEnvironment() {
  return {
    isDesktop: true,
    appVersion: app.getVersion(),
    installationId: installationId(),
    deviceName: os.hostname(),
    platform: process.platform,
  };
}

async function downloadModel(modelRequest) {
  const preferences = readDesktopPreferences();
  if (!preferences.modelDirectory) throw new Error("请先选择模型存储目录。");
  await installCatalogModel(modelRequest, {
    catalog: trustedModelCatalog(),
    modelDirectory: preferences.modelDirectory,
    onProgress: (progress) => mainContents?.send("desktop:model-download-progress", progress),
  });
  return modelPreferencesResponse();
}

function writePrivateSpaceManifest(rootDirectory, name) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("当前系统安全存储不可用，无法准备私密空间。");
  const root = path.resolve(rootDirectory);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const existingEntries = fs.readdirSync(root).filter((entry) => entry !== ".DS_Store");
  if (existingEntries.length) throw new Error("请选择一个空目录来准备本机私密空间。");
  for (const child of ["files", "index", "backups"]) fs.mkdirSync(path.join(root, child), { mode: 0o700 });
  const markerPath = path.join(root, ".planpilot-private-space");
  const manifest = {
    id: crypto.randomUUID(),
    name: String(name || "本机私密空间").trim().slice(0, 120) || "本机私密空间",
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    storageRoot: root,
    status: "prepared",
  };
  fs.writeFileSync(markerPath, safeStorage.encryptString(JSON.stringify(manifest)), { mode: 0o600 });
  const preferences = writeDesktopPreferences({ privateSpaceDirectory: root, privateSpaceId: manifest.id });
  return { manifest, preferences };
}

function readPrivateSpaceManifest(rootDirectory) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("当前系统安全存储不可用，无法读取私密空间。");
  const root = path.resolve(rootDirectory);
  let manifest;
  try {
    const encrypted = fs.readFileSync(path.join(root, ".planpilot-private-space"));
    manifest = JSON.parse(safeStorage.decryptString(encrypted));
  } catch {
    throw new Error("当前私密空间标识无效，或不属于这台设备。");
  }
  if (manifest?.schemaVersion !== 1 || !manifest.id || path.resolve(manifest.storageRoot || "") !== root) {
    throw new Error("当前私密空间标识与所选目录不匹配。");
  }
  return manifest;
}

function timestampForPath(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function nextAvailableDirectory(parentDirectory, stem, suffix = "") {
  const parent = path.resolve(parentDirectory);
  for (let index = 0; index < 1000; index += 1) {
    const numbered = index ? `-${index + 1}` : "";
    const candidate = path.join(parent, `${stem}${numbered}${suffix}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error("无法生成不重复的目录名称，请更换目标目录后重试。");
}

async function createPrivateSpaceBackup(password) {
  const preferences = readDesktopPreferences();
  const root = preferences.privateSpaceDirectory && path.resolve(preferences.privateSpaceDirectory);
  if (!root || !preferences.privateSpaceId) throw new Error("请先准备本机私密空间。");
  const manifest = readPrivateSpaceManifest(root);
  if (manifest.id !== preferences.privateSpaceId) throw new Error("本机偏好与私密空间标识不一致，已停止备份。");
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "选择加密备份的保存位置",
    message: "PlanPilot 会在所选位置新建 .ppbackup 目录，不会覆盖已有文件。",
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const backupDirectory = nextAvailableDirectory(
    result.filePaths[0],
    `PlanPilot-private-${timestampForPath()}`,
    ".ppbackup",
  );
  return createEncryptedBackup({
    spaceRoot: root,
    backupDirectory,
    password,
    metadata: { name: manifest.name, spaceId: manifest.id, schemaVersion: manifest.schemaVersion },
  });
}

async function restorePrivateSpaceBackup(password) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("当前系统安全存储不可用，无法恢复私密空间。");
  const backupSelection = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
    title: "选择 PlanPilot 私密空间备份",
    message: "请选择以 .ppbackup 结尾的加密备份目录。",
  });
  if (backupSelection.canceled || !backupSelection.filePaths[0]) return null;
  const backupDirectory = path.resolve(backupSelection.filePaths[0]);
  if (path.extname(backupDirectory).toLowerCase() !== ".ppbackup") {
    throw new Error("请选择以 .ppbackup 结尾的 PlanPilot 备份目录。");
  }
  const destinationSelection = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "选择恢复后的保存位置",
    message: "PlanPilot 会新建恢复目录，不会覆盖当前私密空间或已有文件。",
  });
  if (destinationSelection.canceled || !destinationSelection.filePaths[0]) return null;
  const targetDirectory = nextAvailableDirectory(
    destinationSelection.filePaths[0],
    `PlanPilot-recovered-${timestampForPath()}`,
  );
  const restored = await restoreEncryptedBackup({ backupDirectory, targetDirectory, password });
  const recoveredFrom = {
    spaceId: typeof restored.metadata.spaceId === "string" ? restored.metadata.spaceId : "unknown",
    backupCreatedAt: restored.createdAt,
    restoredAt: new Date().toISOString(),
  };
  const manifest = {
    id: crypto.randomUUID(),
    name: typeof restored.metadata.name === "string" && restored.metadata.name.trim()
      ? `${restored.metadata.name.trim().slice(0, 110)}（已恢复）`
      : "已恢复的私密空间",
    schemaVersion: 1,
    createdAt: recoveredFrom.restoredAt,
    storageRoot: targetDirectory,
    status: "prepared",
    recoveredFrom,
  };
  await fs.promises.mkdir(path.join(targetDirectory, "files"), { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(path.join(targetDirectory, "index"), { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(path.join(targetDirectory, "backups"), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(
    path.join(targetDirectory, ".planpilot-private-space"),
    safeStorage.encryptString(JSON.stringify(manifest)),
    { mode: 0o600, flag: "wx" },
  );
  const preferences = writeDesktopPreferences({
    privateSpaceDirectory: targetDirectory,
    privateSpaceId: manifest.id,
    privateSpaceRecoveredFrom: recoveredFrom,
  });
  return { ...restored, manifest, preferences };
}

function baseWindowOptions() {
  return {
    width: 1190,
    height: 660,
    minWidth: 1024,
    minHeight: 600,
    center: true,
    useContentSize: false,
    show: false,
    title: "PlanPilot",
    backgroundColor: "#0b1224",
  };
}

function attachNavigationPolicy(contents, configuredUrl) {
  contents.on("will-navigate", (event, target) => {
    if (isAllowedNavigation(target, configuredUrl)) return;
    event.preventDefault();
    if (isPlanPilotWebsiteUrl(target)) void shell.openExternal(target);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNavigation(url, configuredUrl)) return { action: "allow" };
    if (url.startsWith("https://") || isPlanPilotWebsiteUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function keepNativeWindowTitle(window) {
  window.on("page-title-updated", (event) => {
    event.preventDefault();
    window.setTitle("PlanPilot");
  });
  window.setTitle("PlanPilot");
}

function createWorkspaceWindow(options, workspacePreferences) {
  mainWindow?.destroy();
  const webPreferences = {
    preload: path.join(__dirname, "preload.cjs"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    ...workspacePreferences,
  };
  const window = new BrowserWindow({
    ...baseWindowOptions(),
    ...options,
    ...(useMacTitlebar ? {
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 13, y: 6 },
      backgroundColor: "#eff1f7",
      webPreferences: {
        preload: path.join(__dirname, "titlebar-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    } : { webPreferences }),
  });
  mainWindow = window;
  window.once("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      mainContents = null;
    }
  });
  keepNativeWindowTitle(window);

  if (!useMacTitlebar) {
    mainContents = window.webContents;
    return { window, contents: mainContents, titlebarReady: Promise.resolve() };
  }

  // Compatible workspaces draw their backgrounds and drag area to the window edge.
  const workspace = new WebContentsView({
    webPreferences: { ...webPreferences, additionalArguments: ["--planpilot-mac-titlebar"] },
  });
  const contents = workspace.webContents;
  mainContents = contents;
  workspace.setBackgroundColor(options.backgroundColor ?? "#0b1224");
  window.contentView.addChildView(workspace);
  let drawsWorkspaceTitlebar = false;
  const layoutWorkspace = () => {
    const [width, height] = window.getContentSize();
    const fullscreen = window.isFullScreen();
    const url = contents.getURL();
    const pathname = url ? new URL(url).pathname : "";
    const integratedWorkspace = drawsWorkspaceTitlebar && (pathname === "/studio" || pathname.startsWith("/studio/"));
    const top = fullscreen || integratedWorkspace ? 0 : MAC_TITLEBAR_HEIGHT;
    workspace.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    if (url) {
      const showTitlebar = integratedWorkspace && !fullscreen;
      contents.send("desktop:workspace-titlebar-insets", integratedWorkspace,
        showTitlebar ? MAC_WORKSPACE_CONTENT_INSET : 0,
        showTitlebar ? MAC_TITLEBAR_HEIGHT : 0);
    }
  };
  contents.on("did-navigate", () => {
    drawsWorkspaceTitlebar = false;
    layoutWorkspace();
  });
  contents.on("dom-ready", layoutWorkspace);
  contents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
    if (isMainFrame) layoutWorkspace();
  });
  window.on("resize", layoutWorkspace);
  window.on("enter-full-screen", layoutWorkspace);
  window.on("leave-full-screen", layoutWorkspace);
  window.once("closed", () => {
    if (!contents.isDestroyed()) contents.close();
  });
  layoutWorkspace();

  const titlebarReady = window.loadFile(path.join(__dirname, "titlebar.html"));
  contents.on("ipc-message", (event, channel, theme, railWidth, supportsWorkspaceTitlebar) => {
    if (channel !== "desktop:workspace-chrome" || event.senderFrame !== contents.mainFrame ||
        !["default", "dark", "notebook"].includes(theme) ||
        !Number.isInteger(railWidth) || railWidth < 0 || railWidth > 512) return;
    if (drawsWorkspaceTitlebar !== (supportsWorkspaceTitlebar === true)) {
      drawsWorkspaceTitlebar = supportsWorkspaceTitlebar === true;
      layoutWorkspace();
    }
    void titlebarReady.then(() => {
      if (!window.isDestroyed()) window.webContents.send("desktop:titlebar-appearance", theme, railWidth);
    }, () => {});
  });
  return { window, contents, titlebarReady };
}

function broadcastLocalStatus(status) { mainContents?.send("desktop:local-status", status); }

async function showSetup(message = "") {
  if (standalone) {
    dialog.showErrorBox("PlanPilot 本机工作台", message || "本机工作台连接已断开，请重新打开应用。");
    app.quit();
    return;
  }
  activeCloudUrl = "";
  const titlebarHeight = useMacTitlebar ? MAC_TITLEBAR_HEIGHT : 0;
  const { window, contents, titlebarReady } = createWorkspaceWindow({
    width: 760,
    height: SETUP_DEFAULT_HEIGHT + titlebarHeight,
    minWidth: 680,
    minHeight: SETUP_MIN_HEIGHT + titlebarHeight,
    resizable: true,
    backgroundColor: "#f6f7fb",
  });
  await Promise.all([
    titlebarReady,
    contents.loadFile(path.join(__dirname, "setup.html"), { query: message ? { message } : undefined }),
  ]);
  if (window.isDestroyed()) return;
  window.show();
  contents.focus();
  workspaceRuntime ||= new WorkspaceRuntimeManager({ onStatus: broadcastLocalStatus });
  broadcastLocalStatus(await workspaceRuntime.inspect());
}

async function showCloud(cloudUrl) {
  const requestedUrl = new URL(cloudUrl);
  const normalizedUrl = normalizeCloudUrl(cloudUrl);
  if (activeCloudUrl && new URL(activeCloudUrl).origin !== requestedUrl.origin) quickWorkbenchWindow?.close();
  activeCloudUrl = requestedUrl.pathname === "/verify-email" && requestedUrl.searchParams.has("token")
    ? `${normalizedUrl}?${requestedUrl.searchParams.toString()}`
    : normalizedUrl;
  const { window, contents, titlebarReady } = createWorkspaceWindow({}, {
    webSecurity: true,
    allowRunningInsecureContent: false,
    partition: "persist:planpilot-cloud",
  });
  attachNavigationPolicy(contents, activeCloudUrl);
  await Promise.all([titlebarReady, contents.loadURL(activeCloudUrl)]);
  if (window.isDestroyed()) return;
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (mainContents === contents && isMainFrame && code !== -3) {
      void showSetup(`无法连接 ${url}：${description}`);
    }
  });
  window.show();
  contents.focus();
}

function verificationUrlForDesktop(token) {
  const configured = environmentCloudUrl || readStoredConfig().cloudUrl;
  const target = new URL(configured);
  target.pathname = "/verify-email";
  target.search = `?token=${encodeURIComponent(token)}`;
  target.hash = "";
  return target.toString();
}

async function openVerificationInDesktop(token) {
  if (!token) return;
  try {
    await showCloud(verificationUrlForDesktop(token));
  } catch (error) {
    await showSetup(error instanceof Error ? error.message : String(error));
  }
}

function openConfiguredWorkspace(configured) {
  return standalone ? showCloud(configured) : showCloud(desktopLoginUrl(configured));
}

function openMainInterface() {
  if (standalone && !localRuntime?.url) return;
  if (mainWindow && !mainWindow.isDestroyed() && activeCloudUrl) {
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const configured = environmentCloudUrl || readStoredConfig().cloudUrl;
  if (configured) {
    void openConfiguredWorkspace(configured).catch((error) => {
      void showSetup(error instanceof Error ? error.message : String(error));
    });
    return;
  }
  void showSetup();
}

async function openQuickCapture() {
  if (!activeCloudUrl) return;
  if (quickCaptureWindow && !quickCaptureWindow.isDestroyed()) {
    quickCaptureWindow.show();
    quickCaptureWindow.focus();
    return;
  }
  const target = new URL("/studio/work?quickCapture=1", activeCloudUrl);
  const window = new BrowserWindow({
    width: 560, height: 390, minWidth: 440, minHeight: 320, show: false,
    title: "PlanPilot · 快速记任务",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), partition: "persist:planpilot-cloud",
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  quickCaptureWindow = window;
  window.on("closed", () => { if (quickCaptureWindow === window) quickCaptureWindow = null; });
  attachNavigationPolicy(window.webContents, target.href);
  try {
    await window.loadURL(target.href);
    if (!window.isDestroyed()) { window.show(); window.focus(); }
  } catch {
    if (!window.isDestroyed()) window.close();
  }
}

async function openQuickWorkbench() {
  if (!activeCloudUrl) throw new Error("请先连接工作台");
  if (quickWorkbenchWindow && !quickWorkbenchWindow.isDestroyed()) {
    if (!quickWorkbenchWindow.webContents.isLoadingMainFrame()) {
      quickWorkbenchWindow.show();
      quickWorkbenchWindow.focus();
    }
    return;
  }

  const target = new URL(quickWorkbenchPath, activeCloudUrl);
  const saved = readDesktopPreferences().quickWorkbenchSize;
  const width = Number.isInteger(saved?.width) ? Math.max(320, saved.width) : 320;
  quickWorkbenchHeight = Number.isInteger(saved?.height) ? Math.max(320, saved.height) : 320;
  const window = new BrowserWindow({
    width, height: quickWorkbenchHeight, minWidth: 320, minHeight: 320,
    title: "PlanPilot · QuickDesk", frame: false, show: false,
    backgroundColor: "#faf9fb", fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"), partition: "persist:planpilot-cloud",
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      additionalArguments: ["--planpilot-quick-workbench"],
    },
  });
  quickWorkbenchWindow = window;
  const rememberSize = () => {
    const [width, height] = window.getSize();
    if (height >= 320) quickWorkbenchHeight = height;
    writeDesktopPreferences({ quickWorkbenchSize: { width, height: quickWorkbenchHeight } });
  };
  window.on("resized", rememberSize);
  window.on("close", rememberSize);
  window.on("closed", () => { if (quickWorkbenchWindow === window) quickWorkbenchWindow = null; });
  attachNavigationPolicy(window.webContents, target.href);
  try {
    await window.loadURL(target.href);
    if (!window.isDestroyed()) { window.show(); window.focus(); }
  } catch (error) {
    if (!window.isDestroyed()) window.close();
    throw error;
  }
}

function installMenu(quickCaptureAccelerator) {
  const template = [
    {
      label: "PlanPilot",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "打开主界面", accelerator: "CmdOrCtrl+1", click: openMainInterface },
        ...(standalone ? [{ label: "打开本机数据目录", click: () => void shell.openPath(localRuntime.data) }] : [
        { label: "打开启动台", accelerator: "CmdOrCtrl+0", click: () => void showSetup() },
        { label: "启动本地 PlanPilot", click: () => void workspaceRuntime?.start().catch((error) => void showSetup(error.message)) },
        { label: "停止本地服务", click: () => void workspaceRuntime?.stop().catch((error) => dialog.showErrorBox("停止失败", error.message)) },
        { label: "连接设置…", accelerator: "CmdOrCtrl+,", click: () => void showSetup() },
        ]),
        { label: "访问 PlanPilot 官网", click: () => void shell.openExternal(DEFAULT_WEBSITE_URL) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { label: "工作台", submenu: [
      { label: "QuickDesk", click: () => void openQuickWorkbench().catch(() => dialog.showErrorBox("QuickDesk", "暂时无法打开，请确认工作台连接后重试。")) },
      { label: "快速记任务", accelerator: quickCaptureAccelerator, click: () => void openQuickCapture() },
      { label: "重新载入工作台", accelerator: "CmdOrCtrl+R", click: () => mainContents?.reload() },
    ] },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle("desktop:get-config", () => ({
  cloudUrl: activeCloudUrl || readStoredConfig().cloudUrl,
  allowLocalhost: true,
  environmentLocked: standalone || Boolean(environmentCloudUrl),
}));

ipcMain.handle("desktop:get-environment", () => desktopEnvironment());

ipcMain.handle("desktop:work-transcription-status", (event) =>
  isWorkNotesFrame(event) ? workTranscriptionReady() : false);

ipcMain.handle("desktop:request-work-microphone", async (event) => {
  if (!isWorkNotesFrame(event) || !await workTranscriptionReady()) return false;
  const granted = await systemPreferences.askForMediaAccess("microphone");
  if (granted && isWorkNotesFrame(event)) workMicrophoneAllowedUntil = Date.now() + 15000;
  return granted;
});

ipcMain.handle("desktop:transcribe-work-audio", async (event, bytes) => {
  if (!isWorkNotesFrame(event) || !mainWindow) return { error: "请在本机 PlanPilot 桌面端的工作记录中使用转写。" };
  if (workTranscriptionJob) return { error: "已有一段音频正在转写。" };
  const controller = new AbortController();
  workTranscriptionJob = controller;
  try {
    let sourceFile;
    if (bytes === undefined) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        properties: ["openFile"],
        filters: [{ name: "音频或视频", extensions: ["wav", "m4a", "mp3", "webm", "mp4", "mov", "aac", "ogg", "flac", "aiff"] }],
      });
      if (picked.canceled || !isWorkNotesFrame(event) || controller.signal.aborted) return null;
      [sourceFile] = picked.filePaths;
    }
    return await transcribeWorkAudio({ bytes, sourceFile, signal: controller.signal });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "本机转写失败。" };
  } finally {
    workTranscriptionJob = null;
  }
});

ipcMain.handle("desktop:cancel-work-transcription", (event) => {
  if (isWorkNotesFrame(event)) workTranscriptionJob?.abort();
});

ipcMain.handle("desktop:organize-work-transcript", async (event, text) => {
  if (!isWorkNotesFrame(event)) return { error: "请在本机 PlanPilot 工作记录中整理纪要。" };
  try {
    return { text: await organizeWorkTranscript(text) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "无法整理纪要。" };
  }
});

ipcMain.handle("desktop:ima-read", async (event, input) => {
  const frame = event.senderFrame;
  if (event.sender !== mainContents || !frame || frame.parent || !activeCloudUrl
    || new URL(frame.url).origin !== new URL(activeCloudUrl).origin
    || new URL(frame.url).pathname.replace(/\/$/, "") !== "/studio/work/knowledge") {
    return { error: "请在 PlanPilot 工作资料中连接 ima" };
  }
  try {
    return { data: await runImaAction(input) };
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError || error.name === "TimeoutError") {
      return { error: "无法连接 ima 或读取其响应，请稍后重试" };
    }
    return { error: error instanceof Error ? error.message : "ima 请求失败" };
  }
});
ipcMain.handle("desktop:get-local-status", async () => { if (standalone) throw new Error("本机服务由桌面应用自动管理。"); workspaceRuntime ||= new WorkspaceRuntimeManager({ onStatus: broadcastLocalStatus }); return workspaceRuntime.inspect(); });
ipcMain.handle("desktop:complete-quick-capture", (event, saved) => {
  if (!quickCaptureWindow || event.sender !== quickCaptureWindow.webContents) return;
  if (saved === true && mainContents && !mainContents.isDestroyed()) mainContents.send("desktop:task-captured");
  quickCaptureWindow.close();
});
ipcMain.handle("desktop:open-quick-workbench", async (event) => {
  if (event.sender !== mainContents || !event.senderFrame?.url || !activeCloudUrl
    || !isAllowedNavigation(event.senderFrame.url, activeCloudUrl)) {
    throw new Error("请从主工作台打开 QuickDesk");
  }
  await openQuickWorkbench();
});
ipcMain.handle("desktop:control-quick-workbench", (event, action) => {
  const window = quickWorkbenchWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents || !event.senderFrame?.url
    || new URL(event.senderFrame.url).pathname !== quickWorkbenchPath
    || !isAllowedNavigation(event.senderFrame.url, activeCloudUrl)) {
    throw new Error("QuickDesk 窗口不可用");
  }

  const destination = quickWorkbenchRoutes.get(action);
  if (destination && mainWindow && !mainWindow.isDestroyed() && mainContents && !mainContents.isDestroyed()) {
    void mainContents.loadURL(new URL(destination, activeCloudUrl).href).catch(() => {});
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainContents.focus();
    return true;
  }

  if (action === "pin") {
    const pinned = !window.isAlwaysOnTop();
    window.setAlwaysOnTop(pinned);
    return pinned;
  }
  if (action === "close") { window.close(); return true; }
  const [width, height] = window.getSize();
  if (action === "collapse" && height > 62) {
    quickWorkbenchHeight = height;
    window.setMinimumSize(320, 62);
    window.setSize(width, 62);
    return true;
  }
  if (action === "expand") {
    window.setMinimumSize(320, 320);
    window.setSize(width, quickWorkbenchHeight);
    return true;
  }
  return false;
});
ipcMain.handle("desktop:start-local", async () => { if (standalone) throw new Error("本机服务由桌面应用自动管理。"); workspaceRuntime ||= new WorkspaceRuntimeManager({ onStatus: broadcastLocalStatus }); return workspaceRuntime.start(); });
ipcMain.handle("desktop:stop-local", async () => { if (standalone) throw new Error("本机服务由桌面应用自动管理。"); workspaceRuntime ||= new WorkspaceRuntimeManager({ onStatus: broadcastLocalStatus }); return workspaceRuntime.stop(); });
ipcMain.handle("desktop:get-local-logs", async () => { if (standalone) throw new Error("本机服务由桌面应用自动管理。"); workspaceRuntime ||= new WorkspaceRuntimeManager({ onStatus: broadcastLocalStatus }); return workspaceRuntime.logs(); });

ipcMain.handle("desktop:get-model-catalog", () => publicModelCatalog());

ipcMain.handle("desktop:get-model-preferences", () => modelPreferencesResponse());

ipcMain.handle("desktop:choose-model-directory", async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"], title: "选择本地模型目录" });
  if (result.canceled || !result.filePaths[0]) return null;
  await mlxRuntime.stop();
  const preferences = writeDesktopPreferences({ modelDirectory: result.filePaths[0], selectedModel: "", selectedModelId: "" });
  return modelPreferencesResponse(preferences);
});

ipcMain.handle("desktop:select-model", async (_event, modelRequest) => {
  const preferences = readDesktopPreferences();
  const catalog = trustedModelCatalog();
  const model = discoverInstalledModels(preferences.modelDirectory, catalog)
    .find((candidate) => candidate.path === modelRequest || candidate.id === modelRequest);
  if (!model) throw new Error("所选模型不是当前目录中经过官方清单验证的安装。");
  await verifyInstalledModel(model.path, catalog, model.id);
  if (mlxRuntime.status().processRunning && mlxRuntime.status().modelPath !== model.path) await mlxRuntime.stop();
  const next = writeDesktopPreferences({ selectedModel: model.path, selectedModelId: model.id });
  return modelPreferencesResponse(next);
});

ipcMain.handle("desktop:download-model", (_event, modelRequest) => downloadModel(modelRequest));

ipcMain.handle("desktop:get-mlx-runtime-status", () => mlxRuntime.status());

ipcMain.handle("desktop:detect-mlx-runtime", () => mlxRuntime.detect({ refresh: true }));

ipcMain.handle("desktop:start-mlx-runtime", async (_event, modelRequest, requestedPort = 9082) => {
  const preferences = readDesktopPreferences();
  const catalog = trustedModelCatalog();
  const models = discoverInstalledModels(preferences.modelDirectory, catalog);
  const requested = String(modelRequest || preferences.selectedModelId || preferences.selectedModel || "");
  const model = models.find((candidate) => candidate.id === requested || candidate.path === requested);
  if (!model) throw new Error("请先选择并校验官方清单中的本地模型。");
  await verifyInstalledModel(model.path, catalog, model.id);
  writeDesktopPreferences({ selectedModel: model.path, selectedModelId: model.id });
  return mlxRuntime.start({ modelPath: model.path, port: requestedPort });
});

ipcMain.handle("desktop:health-mlx-runtime", () => mlxRuntime.health());

ipcMain.handle("desktop:stop-mlx-runtime", () => mlxRuntime.stop());

ipcMain.handle("desktop:get-private-space-preferences", () => {
  const preferences = readDesktopPreferences();
  return {
    privateSpaceDirectory: preferences.privateSpaceDirectory || "",
    privateSpaceId: preferences.privateSpaceId || "",
    recoveredFrom: preferences.privateSpaceRecoveredFrom || null,
  };
});

ipcMain.handle("desktop:prepare-private-space", async (_event, name) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "选择本机私密空间存储目录",
    message: "请选择一个空目录；PlanPilot 会在此创建加密空间标识及资料目录。",
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return writePrivateSpaceManifest(result.filePaths[0], name);
});

ipcMain.handle("desktop:create-private-space-backup", (_event, password) => createPrivateSpaceBackup(password));

ipcMain.handle("desktop:restore-private-space-backup", (_event, password) => restorePrivateSpaceBackup(password));

ipcMain.handle("desktop:resize-setup", (event, requestedHeight) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainContents || activeCloudUrl) {
    return false;
  }
  const numericHeight = Number(requestedHeight);
  if (!Number.isFinite(numericHeight)) return false;
  const targetHeight = Math.max(SETUP_DEFAULT_HEIGHT, Math.min(SETUP_MAX_HEIGHT, Math.ceil(numericHeight)));
  const [currentWidth, currentHeight] = mainWindow.getContentSize();
  const windowHeight = targetHeight + (useMacTitlebar ? MAC_TITLEBAR_HEIGHT : 0);
  if (currentHeight !== windowHeight) mainWindow.setContentSize(currentWidth, windowHeight, true);
  return targetHeight;
});

ipcMain.handle("desktop:save-cloud-url", async (_event, value) => {
  if (standalone || environmentCloudUrl) throw new Error("云端地址由当前发行包配置，不能在应用内修改。");
  const normalized = writeStoredConfig(value);
  await showCloud(desktopLoginUrl(normalized));
  return { cloudUrl: normalized };
});

app.on("certificate-error", (event, _webContents, _url, _error, _certificate, callback) => {
  event.preventDefault();
  callback(false);
});

app.on("open-url", (event, url) => {
  if (standalone || !isPlanPilotProtocol(url)) return;
  event.preventDefault();
  const token = verificationTokenFromProtocol(url);
  if (!token) return;
  pendingVerificationToken = token;
  if (app.isReady()) void openVerificationInDesktop(token);
});

app.on("second-instance", (_event, commandLine) => {
  const token = verificationTokenFromProtocol(commandLine.find(isPlanPilotProtocol));
  if (!standalone && token) void openVerificationInDesktop(token);
  else if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("before-quit", (event) => {
  if (runtimeShutdownComplete || (!localRuntime && !mlxRuntime.status().processRunning)) return;
  event.preventDefault();
  if (localRuntime?.stopping) return;
  void Promise.allSettled([localRuntime?.stop(), mlxRuntime.stop({ graceMs: 3000 })]).finally(() => {
    runtimeShutdownComplete = true;
    app.quit();
  });
});

app.whenReady().then(async () => {
  if (!hasInstanceLock) return;
  app.setName("PlanPilot");
  if (!standalone) {
    registerPlanPilotProtocol();
    ipcMain.handle("desktop:workspace-backup", () => null);
  }
  const workspaceSession = secureSession();
  if (standalone) {
    const { Standalone } = require("./standalone.cjs");
    const failure = error => {
      if (!localRuntime?.stopping) dialog.showErrorBox("PlanPilot 本机工作台", error.message);
      app.quit();
    };
    localRuntime = new Standalone(localRoot, app.getPath("userData"), failure);
    const splash = new BrowserWindow({ width: 356, height: 120, frame: false, resizable: false,
      backgroundColor: "#111827", webPreferences: { sandbox: true, contextIsolation: true } });
    await splash.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
      '<style>body{background:#111827;color:white;font:600 20px system-ui;margin:26px 32px}p{font:14px system-ui;color:#cbd5e1;margin-top:8px}</style>PlanPilot<p>正在打开本机工作台…</p>'));
    try {
      const restored = await localRuntime.start(workspaceSession);
      require("./backup.cjs").installBackups({
        app, dialog, ipcMain, runtime: localRuntime, window: () => mainWindow,
        trusted: event => event.sender === mainContents && event.senderFrame && !event.senderFrame.parent &&
          new URL(event.senderFrame.url).origin === new URL(localRuntime.url).origin &&
          new URL(event.senderFrame.url).pathname === "/studio/settings",
      });
      if (restored) {
        splash.hide();
        await dialog.showMessageBox({message: restored === "restored" ? "工作区已恢复" : "恢复失败，请检查备份文件和可用空间。"});
      }
      pendingVerificationToken = "";
    } catch (error) {
      failure(error);
      return;
    } finally {
      splash.destroy();
    }
  }
  const preferredCaptureShortcut = "CommandOrControl+Shift+Space";
  const globalCaptureShortcut = [preferredCaptureShortcut, "CommandOrControl+Alt+Shift+Space"]
    .find((shortcut) => globalShortcut.register(shortcut, () => void openQuickCapture()));
  if (!globalCaptureShortcut) console.warn("PlanPilot could not register a global quick capture shortcut");
  installMenu(globalCaptureShortcut ?? preferredCaptureShortcut);
  if (pendingVerificationToken) {
    const token = pendingVerificationToken;
    pendingVerificationToken = "";
    await openVerificationInDesktop(token);
  } else {
    const configured = environmentCloudUrl || readStoredConfig().cloudUrl;
    await openConfiguredWorkspace(configured).catch((error) => (
      showSetup(error instanceof Error ? error.message : String(error))
    ));
  }
});

app.on("will-quit", () => globalShortcut.unregisterAll());

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    openMainInterface();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
