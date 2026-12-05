// The console as the CLI serves it. `?mode=browser` runs it like the website
// (Web Serial, no agent), which also works without the CLI server.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { InklessConsole, createAgentConnection, createBrowserConnection, type Tool } from "./index";
import "./styles/console.css";

const params = new URLSearchParams(location.search);
const browser = params.get("mode") === "browser";
const tool = (["label", "image", "blueprint"] as const).find((t) => t === params.get("tool")) as Tool | undefined;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <InklessConsole
      connection={browser ? createBrowserConnection() : createAgentConnection()}
      showAgentPanel={!browser}
      initialTool={tool}
    />
  </StrictMode>,
);
