import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { restoreSession } from "./session";
import { App, LoadingPantry } from "./app";
import "./styles.css";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Pantry Pulse root element is missing");
}

const restored = restoreSession();

createRoot(root).render(
  <StrictMode>
    <Suspense fallback={<LoadingPantry label="Checking session" />}>
      <App restored={restored} />
    </Suspense>
  </StrictMode>,
);
