import { useState } from "react";
import { InklessConsole, createBrowserConnection } from "@inkless/console";
import { withBase } from "../../lib/base.js";
import { toolTitle } from "../../lib/tools.js";

type Tool = "label" | "image" | "model" | "blueprint";

/** The console on the website: Web Serial printing, no agent. Switching tabs keeps the URL in step. */
export default function ToolConsole({ tool }: { tool: Tool }) {
  const [connection] = useState(createBrowserConnection);
  return (
    <InklessConsole
      connection={connection}
      initialTool={tool}
      showAgentPanel={false}
      onToolChange={(next: Tool) => {
        history.replaceState(history.state, "", withBase(`/${next}/`));
        document.title = toolTitle(next);
      }}
    />
  );
}
