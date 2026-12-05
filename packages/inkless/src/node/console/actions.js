// @ts-check
// What the console server does with a real printer: print a design, check the link.
import { getPrinter } from "../../core/printers/index.js";
import { runSession } from "../../core/session.js";
import { printPages, renderPages } from "../design.js";
import { openTransport as realTransport } from "../transports/index.js";

/**
 * @param {{ openTransport?: typeof realTransport, render?: typeof renderPages, address?: string, name?: string }} [options]
 *   openTransport and render can be swapped for fakes in tests.
 */
export function printerActions({ openTransport = realTransport, render = renderPages, address, name } = {}) {
  return {
    async print(design) {
      const pages = await render(design);
      const count = await printPages(design, pages, { openTransport, address, name });
      return `Printed ${count} ${count === 1 ? "label" : "labels"}`;
    },
    async check({ printer: id, address: given }) {
      const printer = getPrinter(id);
      const transport = await openTransport({ printer, address: given ?? address, name });
      try {
        await runSession({ transport, printer });
      } finally {
        await transport.close();
      }
      return `${printer.name} answered its ${printer.handshakeName}`;
    },
  };
}
