// @ts-check
// Foreground console server and agent console subcommands (show, say, wait, get, stop, link).
import { getPrinter } from "../../core/printers/index.js";
import { SITE_URL, shareLink } from "../../core/formats/share.js";
import { designFor } from "../design.js";
import { startConsoleServer } from "../console/server.js";
import { printerActions } from "../console/actions.js";
import { ask, call, findServer, openBrowser, requireServer, showDesign } from "../console/client.js";
import { designOf, fail, intOption, save } from "./args.js";

/** `inkless console` in the foreground: serve until stopped. */
export async function runConsole(input, values, log) {
  const running = await findServer();
  if (running) {
    if (input) {
      await showDesign(await designFor(input, { printer: values.printer }), {
        noOpen: values["no-open"], port: values.port, address: values.address, name: values.name, agentName: values.as, log,
      });
    }
    log(`console already running: http://127.0.0.1:${running.port}`);
    if (!values["no-open"]) openBrowser(`http://127.0.0.1:${running.port}`);
    return;
  }
  const printerId = getPrinter(values.printer).id;
  const actions = printerActions({ address: values.address, name: values.name });
  const server = await startConsoleServer({ port: intOption(values.port, "port", 0, 65535), printerId, ...actions });
  if (input) {
    const design = await designFor(input, { printer: printerId });
    server.state.design = design;
    server.state.printer.id = design.printer;
  }
  log(`inkless console: ${server.url}  (Ctrl-C to stop)`);
  if (!values["no-open"]) openBrowser(server.url);
  await new Promise((done) => {
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, done);
  });
  await server.close();
}

export async function runConsoleSubcommand(command, input, values, log) {
  if (command === "console show") {
    return showDesign(await designOf(input, values), {
      noOpen: values["no-open"], port: values.port, address: values.address, name: values.name, agentName: values.as, log,
    });
  }
  if (command === "console link") return log(await shareLink(await designOf(input, values), process.env.INKLESS_SITE || SITE_URL));
  const { port, state, pid } = await requireServer();
  if (command === "console say") {
    await ask(port, "POST", "/api/messages", { from: "agent", text: input, agentName: values.as });
    return log("sent");
  }
  if (command === "console get") {
    if (!state.design) fail("the console has no design yet");
    const text = JSON.stringify(state.design, null, 2);
    return values.out ? log(`saved to ${await save(values.out, text)}`) : log(text);
  }
  if (command === "console stop") {
    process.kill(pid, "SIGTERM");
    return log("console stopped");
  }
  // wait: answer at once if the human has already approved, else long poll for the next change
  const until = values.until ?? "approved";
  if (!["approved", "any"].includes(until)) fail("--until is approved or any");
  const seconds = intOption(values.timeout, "timeout", 1, 3600) ?? 600;
  const since = intOption(values.since, "since", 0, 1e9) ?? (until === "approved" && ["approved", "printing", "printed", "error"].includes(state.status) ? 0 : state.rev);
  const answer = await call(port, "GET", `/api/wait?since=${since}&until=${until}&timeout=${seconds}`, undefined, (seconds + 10) * 1000);
  if (answer.status === 204) return 2;
  const { event, rev, status, design, messages } = answer.body;
  log(JSON.stringify({ event, rev, status, design, messages }));
  return event === "error" ? 1 : 0;
}
