// @ts-check
// What the console server does with a real printer: print a design, check the link.
import { getPrinter, printers } from "../../core/printers/index.js";
import { runSession } from "../../core/session.js";
import { printPages, renderPages } from "../design.js";
import { openTransport as realTransport, pairedDevices as realPairedDevices } from "../transports/index.js";

/**
 * @param {{
 *   openTransport?: typeof realTransport,
 *   pairedDevices?: typeof realPairedDevices,
 *   render?: typeof renderPages,
 *   address?: string,
 *   name?: string,
 * }} [options]
 *   openTransport, pairedDevices and render can be swapped for fakes in tests.
 */
export function printerActions({ openTransport = realTransport, pairedDevices = realPairedDevices, render = renderPages, address, name } = {}) {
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
    async listPrinters() {
      const devices = await pairedDevices();
      const supported = [];
      const other = [];
      for (const d of devices) {
        const match = Object.values(printers).find((p) => d.name.toLowerCase().includes(p.bluetoothName.toLowerCase()));
        if (match) supported.push({ id: match.id, name: d.name, address: d.address });
        else if (d.name) other.push({ name: d.name, address: d.address });
      }
      return { supported, other };
    },
  };
}
