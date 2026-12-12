import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./app.css";
import { App } from "./App";
import { connectLive } from "./store";

connectLive();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
