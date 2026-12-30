import { createRoot } from "react-dom/client";
import "./index.css";
import { getCloudConfig } from "./lib/runtimeConfig";

const root = createRoot(document.getElementById("root")!);

// The store connection must be known before the app (and its database client) loads. A packaged
// app with none asks for a store code; demo mode (no connection at all) exists only in development.
if (!getCloudConfig() && !import.meta.env.DEV) {
  void import("./components/ConnectStore").then(({ ConnectStore }) => root.render(<ConnectStore />));
} else {
  void import("./App.tsx").then(({ default: App }) => root.render(<App />));
}
