import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { startMonitoring } from "./lib/monitoring";
import "./styles/tokens.css";
import "./styles/global.css";

startMonitoring(import.meta.env.VITE_SENTRY_DSN, import.meta.env.VITE_SENTRY_ENVIRONMENT);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
