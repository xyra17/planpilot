const { ipcRenderer } = require("electron");

ipcRenderer.on("desktop:titlebar-appearance", (_event, theme, railWidth) => {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.setProperty("--titlebar-rail-width", `${railWidth}px`);
});
