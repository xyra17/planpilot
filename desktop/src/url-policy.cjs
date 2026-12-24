const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const PLANPILOT_WEBSITE_ORIGIN = "http://127.0.0.1:3410";
const PLANPILOT_PUBLIC_WEBSITE_ORIGIN = "https://planpilot-website.planpilot-wxyra.workers.dev";

function normalizeCloudUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error("请填写 PlanPilot 云端地址。");

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("请填写完整的 HTTPS 地址。");
  }

  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(isLoopback && parsed.protocol === "http:")) {
    throw new Error("本机地址可使用 HTTP localhost；远程地址必须使用 HTTPS。");
  }
  if (parsed.username || parsed.password) throw new Error("地址中不能包含账号或密码。");

  parsed.hash = "";
  parsed.search = "";
  parsed.pathname = parsed.pathname === "/" ? "/studio/work" : parsed.pathname.replace(/\/$/, "");
  return parsed.toString();
}

function desktopLoginUrl(value) {
  const parsed = new URL(normalizeCloudUrl(value));
  parsed.pathname = "/login";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function isAllowedNavigation(target, configuredUrl) {
  try {
    const targetUrl = new URL(target);
    const configured = new URL(configuredUrl);
    return targetUrl.origin === configured.origin;
  } catch {
    return false;
  }
}

function isPlanPilotWebsiteUrl(target) {
  try {
    return [PLANPILOT_WEBSITE_ORIGIN, PLANPILOT_PUBLIC_WEBSITE_ORIGIN].includes(new URL(target).origin);
  } catch {
    return false;
  }
}

module.exports = { desktopLoginUrl, isAllowedNavigation, isPlanPilotWebsiteUrl, normalizeCloudUrl, PLANPILOT_WEBSITE_ORIGIN, PLANPILOT_PUBLIC_WEBSITE_ORIGIN };
