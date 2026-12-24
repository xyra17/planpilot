const form = document.querySelector("#cloud-form");
const input = document.querySelector("#cloud-url");
const errorMessage = document.querySelector("#error-message");
const submitButton = form.querySelector("button[type='submit']");
const connectionOptions = document.querySelector(".connection-options");
const pageMain = document.querySelector("main");
const localState = document.querySelector("#local-state");
const localStatus = document.querySelector("#local-status");
const localStatusTitle = document.querySelector("#local-status-title");
const localStatusDetail = document.querySelector("#local-status-detail");
const startLocalButton = document.querySelector("#start-local");
const localWarning = document.querySelector("#local-warning");
let localReady = false;

const SETUP_DEFAULT_HEIGHT = 520;
let resizeFrame = 0;

function syncSetupWindowHeight() {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    const contentHeight = Math.max(SETUP_DEFAULT_HEIGHT, Math.ceil(pageMain.getBoundingClientRect().height));
    void window.planpilotDesktop.resizeSetup(contentHeight);
  });
}

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.hidden = !message;
  syncSetupWindowHeight();
}

function userFacingError(error) {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+': Error:\s*/, "");
}

function renderLocalStatus(status = {}) {
  localReady = status.phase === "ready";
  localWarning.textContent = (status.warnings || []).join("\n");
  localWarning.hidden = !localWarning.textContent;
  const labels = { idle: "未检查", checking: "检查中", docker: "启动 Docker", starting: "启动中", ready: "已就绪", stopping: "停止中", stopped: "已停止", error: "错误" };
  localState.textContent = labels[status.phase] || status.phase || "未检查"; localState.dataset.phase = status.phase || "idle"; localStatus.dataset.phase = status.phase || "idle";
  localStatusTitle.textContent = status.phase === "ready" ? "服务已就绪" : status.phase === "error" ? "服务启动失败" : status.phase === "stopped" ? "服务已停止" : status.phase === "starting" || status.phase === "docker" ? "正在启动服务" : "服务未启动";
  localStatusDetail.textContent = status.detail || "需要使用时点击启动。";
  startLocalButton.disabled = ["checking", "docker", "starting", "stopping"].includes(status.phase);
  startLocalButton.textContent = localReady ? "进入工作台" : "启动 PlanPilot";
  syncSetupWindowHeight();
}

async function initialize() {
  const config = await window.planpilotDesktop.getConfig();
  input.value = config.cloudUrl || "";
  if (config.environmentLocked) {
    input.disabled = true;
    submitButton.disabled = true;
  }
  const initialMessage = new URLSearchParams(window.location.search).get("message");
  if (initialMessage) showError(initialMessage);
  renderLocalStatus(await window.planpilotDesktop.getLocalStatus());
}

window.planpilotDesktop.onLocalStatus(renderLocalStatus);
startLocalButton.addEventListener("click", async () => {
  showError("");
  try {
    if (!localReady) {
      renderLocalStatus({ phase: "starting", detail: "正在启动 PlanPilot 服务…" });
      const status = await window.planpilotDesktop.startLocal();
      renderLocalStatus(status);
      // Keep the non-blocking notice visible after startup. The services are
      // already running; entering the workspace needs no further startup.
      if (status.warnings?.length) return;
    }
    await window.planpilotDesktop.saveCloudUrl(input.value || "http://127.0.0.1:3000/login");
  } catch (error) {
    showError(userFacingError(error));
  }
});

connectionOptions.addEventListener("toggle", syncSetupWindowHeight);
new ResizeObserver(syncSetupWindowHeight).observe(pageMain);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("");
  submitButton.disabled = true;
  submitButton.textContent = "正在连接…";
  try {
    await window.planpilotDesktop.saveCloudUrl(input.value);
  } catch (error) {
    showError(userFacingError(error));
    submitButton.disabled = false;
    submitButton.textContent = "打开";
  }
});

void initialize().catch((error) => showError(userFacingError(error)));
