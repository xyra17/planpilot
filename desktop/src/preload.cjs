const { contextBridge, ipcRenderer, webFrame } = require("electron");

ipcRenderer.on("desktop:task-captured", () => window.dispatchEvent(new Event("planpilot:desktop-task-captured")));

if (process.isMainFrame && process.argv.includes("--planpilot-mac-titlebar")) {
  let titlebarInsets;

  ipcRenderer.on("desktop:workspace-titlebar-insets", (_event, integrated, contentInset, railInset) => {
    titlebarInsets = { integrated, contentInset: `${contentInset}px`, railInset: `${railInset}px` };
    applyTitlebarInsets();
  });

  function applyTitlebarInsets() {
    const root = document.documentElement;
    if (!root || !titlebarInsets) return;
    const { integrated, contentInset, railInset } = titlebarInsets;
    root.toggleAttribute("data-planpilot-workspace-titlebar", integrated);
    if (root.style.getPropertyValue("--planpilot-workspace-top-inset") !== contentInset) {
      root.style.setProperty("--planpilot-workspace-top-inset", contentInset);
    }
    if (root.style.getPropertyValue("--planpilot-workspace-rail-inset") !== railInset) {
      root.style.setProperty("--planpilot-workspace-rail-inset", railInset);
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    let workspace = null;
    let previousTheme;
    let previousRailWidth;
    let previousTitlebarSupport;
    const workspaceResize = new ResizeObserver(sendAppearance);

    function sendAppearance() {
      // React can reconcile the document attributes after the preload has set them.
      root.toggleAttribute("data-planpilot-mac-titlebar", true);
      applyTitlebarInsets();
      const nextWorkspace = document.querySelector(".app-shell > .app-main");
      if (nextWorkspace !== workspace) {
        workspaceResize.disconnect();
        workspace = nextWorkspace;
        if (workspace) workspaceResize.observe(workspace);
      }
      const theme = root.dataset.theme ?? "default";
      const workspaceLeft = workspace?.getBoundingClientRect().left ?? 0;
      const railWidth = Math.max(0, Math.round(workspaceLeft * webFrame.getZoomFactor()));
      const supportsWorkspaceTitlebar = workspace !== null &&
        getComputedStyle(workspace).getPropertyValue("--planpilot-desktop-workspace-titlebar").trim() === "1";
      if (theme === previousTheme && railWidth === previousRailWidth && supportsWorkspaceTitlebar === previousTitlebarSupport) return;
      previousTheme = theme;
      previousRailWidth = railWidth;
      previousTitlebarSupport = supportsWorkspaceTitlebar;
      ipcRenderer.send("desktop:workspace-chrome", theme, railWidth, supportsWorkspaceTitlebar);
    }

    new MutationObserver(sendAppearance).observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-planpilot-mac-titlebar", "data-planpilot-workspace-titlebar", "style"],
    });
    new MutationObserver(() => {
      if (!workspace?.isConnected) sendAppearance();
    }).observe(document.body, { childList: true, subtree: true });
    sendAppearance();
  }, { once: true });
}

contextBridge.exposeInMainWorld("planpilotDesktop", {
  workTranscriptionStatus: () => ipcRenderer.invoke("desktop:work-transcription-status"),
  requestWorkMicrophone: () => ipcRenderer.invoke("desktop:request-work-microphone"),
  transcribeWorkAudio: (bytes) => ipcRenderer.invoke("desktop:transcribe-work-audio", bytes),
  organizeWorkTranscript: (text) => ipcRenderer.invoke("desktop:organize-work-transcript", text),
  cancelWorkTranscription: () => ipcRenderer.invoke("desktop:cancel-work-transcription"),
  readIma: (request) => ipcRenderer.invoke("desktop:ima-read", request),
  completeQuickCapture: (saved) => ipcRenderer.invoke("desktop:complete-quick-capture", saved),
  openQuickWorkbench: () => ipcRenderer.invoke("desktop:open-quick-workbench"),
  ...(process.argv.includes("--planpilot-quick-workbench") ? {
    controlQuickWorkbench: (action) => ipcRenderer.invoke("desktop:control-quick-workbench", action),
  } : {}),
  getConfig: () => ipcRenderer.invoke("desktop:get-config"),
  workspaceBackup: (action, name) => ipcRenderer.invoke("desktop:workspace-backup", action, name),
  getEnvironment: () => ipcRenderer.invoke("desktop:get-environment"),
  getLocalStatus: () => ipcRenderer.invoke("desktop:get-local-status"),
  startLocal: () => ipcRenderer.invoke("desktop:start-local"),
  stopLocal: () => ipcRenderer.invoke("desktop:stop-local"),
  getLocalLogs: () => ipcRenderer.invoke("desktop:get-local-logs"),
  onLocalStatus: (callback) => { const listener = (_event, value) => callback(value); ipcRenderer.on("desktop:local-status", listener); return () => ipcRenderer.removeListener("desktop:local-status", listener); },
  saveCloudUrl: (url) => ipcRenderer.invoke("desktop:save-cloud-url", url),
  getModelCatalog: () => ipcRenderer.invoke("desktop:get-model-catalog"),
  getModelPreferences: () => ipcRenderer.invoke("desktop:get-model-preferences"),
  chooseModelDirectory: () => ipcRenderer.invoke("desktop:choose-model-directory"),
  selectModel: (modelRequest) => ipcRenderer.invoke("desktop:select-model", modelRequest),
  downloadModel: (modelRequest) => ipcRenderer.invoke("desktop:download-model", modelRequest),
  onModelDownloadProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("desktop:model-download-progress", listener);
    return () => ipcRenderer.removeListener("desktop:model-download-progress", listener);
  },
  getMlxRuntimeStatus: () => ipcRenderer.invoke("desktop:get-mlx-runtime-status"),
  detectMlxRuntime: () => ipcRenderer.invoke("desktop:detect-mlx-runtime"),
  startMlxRuntime: (modelRequest, port) => ipcRenderer.invoke("desktop:start-mlx-runtime", modelRequest, port),
  healthMlxRuntime: () => ipcRenderer.invoke("desktop:health-mlx-runtime"),
  stopMlxRuntime: () => ipcRenderer.invoke("desktop:stop-mlx-runtime"),
  getPrivateSpacePreferences: () => ipcRenderer.invoke("desktop:get-private-space-preferences"),
  preparePrivateSpace: (name) => ipcRenderer.invoke("desktop:prepare-private-space", name),
  createPrivateSpaceBackup: (password) => ipcRenderer.invoke("desktop:create-private-space-backup", password),
  restorePrivateSpaceBackup: (password) => ipcRenderer.invoke("desktop:restore-private-space-backup", password),
  resizeSetup: (height) => ipcRenderer.invoke("desktop:resize-setup", height),
});
