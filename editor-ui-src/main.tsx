// Entry point of the editor inside Amble's Video editor panel. It takes the place of the editor's
// own main.tsx: no service worker, no website routes, no desktop shell.
import React from "react";
import ReactDOM from "react-dom/client";
import App from "../../src/App";
import "../../src/index.css";
import "./amble.css";
import { AppProviders } from "../../src/components/AppProviders";
import { initCustomFonts } from "../../src/components/editor/inspector/font-options";
import { installRawWorker } from "../../src/services/raw-worker-client";
import { startRawThumbnailSync } from "../../src/services/raw-thumbnails";
import { initWebI18n } from "../../src/i18n/init";
import { followLanguageDictionary } from "@openreel/i18n/translate";
import { connectHost } from "./host";

initWebI18n();
followLanguageDictionary();
installRawWorker();
startRawThumbnailSync();
void initCustomFonts();

// The editor's first-run tour is for its standalone app.
localStorage.setItem("openreel-onboarding-complete", "true");
location.hash = "#/editor";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </React.StrictMode>,
);
void connectHost();
