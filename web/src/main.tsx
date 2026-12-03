import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { createFirebaseServices } from "./firebaseServices";
import { ServicesContext } from "./services";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root が見つかりません");

createRoot(root).render(
  <StrictMode>
    <ServicesContext.Provider value={createFirebaseServices()}>
      <App />
    </ServicesContext.Provider>
  </StrictMode>,
);
