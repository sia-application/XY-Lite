import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { createFirebaseServices } from "./firebaseServices";
import { clearHistoryLayers } from "./history";
import { ServicesContext } from "./services";
import "./styles.css";

// 読み込み直すとフィードから始まるので、前に開いていた画面の履歴の印を消す
clearHistoryLayers();

const root = document.getElementById("root");
if (!root) throw new Error("#root が見つかりません");

createRoot(root).render(
  <StrictMode>
    <ServicesContext.Provider value={createFirebaseServices()}>
      <App />
    </ServicesContext.Provider>
  </StrictMode>,
);
