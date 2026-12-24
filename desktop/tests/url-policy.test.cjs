const test = require("node:test");
const assert = require("node:assert/strict");
const { desktopLoginUrl, isAllowedNavigation, isPlanPilotWebsiteUrl, normalizeCloudUrl } = require("../src/url-policy.cjs");

test("normalizes an HTTPS origin to the product route", () => {
  assert.equal(normalizeCloudUrl("https://app.planpilot.test"), "https://app.planpilot.test/studio/work");
});

test("keeps an explicit hosted product route", () => {
  assert.equal(normalizeCloudUrl("https://app.planpilot.test/studio/settings/"), "https://app.planpilot.test/studio/settings");
});

test("desktop startup always enters through login on the configured origin", () => {
  assert.equal(desktopLoginUrl("https://app.planpilot.test"), "https://app.planpilot.test/login");
  assert.equal(desktopLoginUrl("https://app.planpilot.test/studio/work"), "https://app.planpilot.test/login");
  assert.equal(desktopLoginUrl("http://127.0.0.1:3000/studio/settings"), "http://127.0.0.1:3000/login");
});

test("rejects insecure remote origins", () => {
  assert.throws(() => normalizeCloudUrl("http://planpilot.test"), /HTTPS/);
});

test("allows HTTP only for loopback addresses", () => {
  assert.equal(normalizeCloudUrl("http://localhost:3000"), "http://localhost:3000/studio/work");
  assert.equal(normalizeCloudUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000/studio/work");
  assert.throws(() => normalizeCloudUrl("http://192.168.1.5:3000"), /远程地址必须使用 HTTPS/);
});

test("navigation remains on the configured cloud origin", () => {
  const configured = "https://app.planpilot.test/studio/work";
  assert.equal(isAllowedNavigation("https://app.planpilot.test/studio/goals", configured), true);
  assert.equal(isAllowedNavigation("https://evil.test/studio/work", configured), false);
});

test("recognizes only the dedicated loopback website origin", () => {
  assert.equal(isPlanPilotWebsiteUrl("http://127.0.0.1:3410/"), true);
  assert.equal(isPlanPilotWebsiteUrl("http://127.0.0.1:3410/product"), true);
  assert.equal(isPlanPilotWebsiteUrl("http://localhost:3410/"), false);
  assert.equal(isPlanPilotWebsiteUrl("https://planpilot.test/"), false);
  assert.equal(isPlanPilotWebsiteUrl("https://planpilot-website.planpilot-wxyra.workers.dev/"), true);
});
