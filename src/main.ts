import "./fonts.css";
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

// Offline support after the first visit: production builds only (spec section 16).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((err: unknown) => {
      console.warn("Service worker registration failed", err);
    });
  });
}
