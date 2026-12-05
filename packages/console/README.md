# @inkless/console

The inkless console: label designer, formats gallery, image studio and blueprint, in React.
It runs in two places with the same code:

- **The website** ([inkless.sh/label](https://inkless.sh/label/)) mounts it with the
  browser connection and prints over Web Serial Bluetooth in Chrome and Edge.
- **The CLI** (`inkless console`) serves the built app on localhost with the agent
  connection: the agent pushes designs, you edit and approve, the host prints.

This package is private to the repository. The `inkless` npm package ships its build.

## Use

```tsx
import { InklessConsole, createBrowserConnection } from "@inkless/console";
import "@inkless/console/styles.css";

<InklessConsole connection={createBrowserConnection()} initialTool="label" />;
```

| Prop | |
| --- | --- |
| `connection` | `createBrowserConnection()` (Web Serial) or `createAgentConnection()` (the CLI server) |
| `initialTool` | `"label"`, `"image"` or `"blueprint"` |
| `initialDesign` | a design to start from |
| `showAgentPanel` | the chat and Approve panel, for agent sessions |
| `onToolChange` | called when the user switches tools |

All styles sit under `.inkless-console`. The page must load Instrument Sans and IBM Plex
Mono, and give the console a height.

## Develop

```sh
npm run dev -w @inkless/console     # Vite; add ?mode=browser to run without the CLI server
npm test -w @inkless/console        # Vitest
npm run build -w @inkless/console   # dist/, served by inkless console
```

With the CLI server: `npx inkless console --no-open --port 4380` in one terminal and
`npx inkless console show <design.json>` in another.
