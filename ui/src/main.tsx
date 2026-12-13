import { createRoot, type Root } from "react-dom/client";
import "./styles.css";
import "./app.css";
import { App } from "./App";
import { connectLive } from "./store";

const container = document.getElementById("root")! as HTMLElement & { __ssRoot?: Root };
if (!container.__ssRoot) {
  connectLive();
  container.__ssRoot = createRoot(container);
}
container.__ssRoot.render(<App />);
