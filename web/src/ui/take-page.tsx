import "@fontsource/b612/400.css";
import "@fontsource/b612/700.css";
import "@fontsource/b612-mono/400.css";
import "@fontsource/b612-mono/700.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Take } from "./Take";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Take />
  </StrictMode>,
);
