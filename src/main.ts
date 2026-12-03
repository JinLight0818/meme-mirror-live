import "./styles.css";
import { MemeMirrorApp } from "./ui/app";

const root = document.getElementById("app");
if (!root) throw new Error("#app container missing");
const app = new MemeMirrorApp(root);
void app.init();
