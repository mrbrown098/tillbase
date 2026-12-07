import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./context";
import "./styles.css";
import "./pos/pos.css";
import "./responsive.css";
import { watchTables } from "./responsive";

watchTables();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
