import "./styles.css";
import { MemeMirrorApp } from "./ui/app";

declare global {
  interface Window {
    __memeMirror?: {
      version: number;
      metrics: () => Record<string, unknown>;
    };
    __memeMirrorEval?: {
      evaluate: (dataUrl: string) => Promise<unknown>;
    };
  }
}

const root = document.getElementById("app");
if (!root) throw new Error("#app container missing");
const app = new MemeMirrorApp(root);
window.__memeMirror = {
  version: 1,
  metrics: () => app.getMetrics(),
};
if (new URLSearchParams(location.search).has("eval")) {
  window.__memeMirrorEval = {
    evaluate: (dataUrl: string) => app.evaluateImage(dataUrl),
  };
}
void app.init();
