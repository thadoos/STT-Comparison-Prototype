import "./styles.css";

const app = document.querySelector<HTMLElement>("#app");
if (app) {
  const heading = document.createElement("h1");
  heading.textContent = "Speech-to-Text Comparison";
  app.append(heading);
}
