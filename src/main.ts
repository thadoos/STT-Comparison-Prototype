import "./styles.css";
import { startApp } from "./app";

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  startApp(root).catch((err: unknown) => {
    console.error("Start-up failed", err);
    const p = document.createElement("p");
    p.setAttribute("role", "alert");
    p.textContent = `The app could not start. ${err instanceof Error ? err.message : String(err)}`;
    root.append(p);
  });
}
