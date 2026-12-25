import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";

// 跟随 uTools 主题（若提供 isDarkColors）或系统颜色方案切换亮暗令牌。
type UtoolsTheme = { isDarkColors?: () => boolean };
const utoolsTheme = (window as Window & { utools?: UtoolsTheme }).utools;
const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
function applyTheme() {
  let dark = scheme?.matches ?? false;
  try {
    if (typeof utoolsTheme?.isDarkColors === "function")
      dark = utoolsTheme.isDarkColors();
  } catch {
    // 主题接口不可用时退回系统颜色方案
  }
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
applyTheme();
scheme?.addEventListener?.("change", applyTheme);
window.addEventListener("focus", applyTheme);

createApp(App).mount("#app");
