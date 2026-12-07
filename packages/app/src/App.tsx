import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { InklessConsole, createBrowserConnection, type Connection, type Tool } from "@inkless/console";
import type { Design, PrinterId } from "inkless";
import { createCapacitorBytePipe } from "./bluetooth/capacitorPipe";
import { createNativeConnection } from "./bluetooth/connection";
import type { PairedDevice } from "./bluetooth/pipe";
import { resolveAppLink } from "./links";

type PickerRequest = {
  printerId: PrinterId;
  devices: PairedDevice[];
  resolve: (device: PairedDevice | null) => void;
};

type LoadedLink = {
  id: number;
  tool: Tool;
  design?: Design;
};

export function App() {
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [link, setLink] = useState<LoadedLink>({ id: 0, tool: "label" });
  const [linkError, setLinkError] = useState<string | null>(null);
  const pickerRef = useRef<PickerRequest | null>(null);
  pickerRef.current = picker;

  const pickDevice = useCallback((devices: PairedDevice[], printerId: PrinterId) => {
    return new Promise<PairedDevice | null>((resolve) => {
      setPicker({ printerId, devices, resolve });
    });
  }, []);

  const [connection] = useState<Connection>(() =>
    Capacitor.isNativePlatform()
      ? createNativeConnection(createCapacitorBytePipe(), { pickDevice })
      : createBrowserConnection(),
  );

  const openUrl = useCallback(
    async (url: string) => {
      try {
        const resolved = await resolveAppLink(url, () => connection.savedFormats?.() ?? Promise.resolve([]));
        if (!resolved) return;
        setLinkError(null);
        setLink((prev) => ({ id: prev.id + 1, tool: resolved.tool, design: resolved.design }));
      } catch (error) {
        setLinkError(error instanceof Error ? error.message : String(error));
      }
    },
    [connection],
  );

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    CapApp.getLaunchUrl()
      .then((launch) => {
        if (active && launch?.url) openUrl(launch.url);
      })
      .catch(() => {});
    const listener = CapApp.addListener("appUrlOpen", ({ url }) => {
      if (active && url) openUrl(url);
    });
    return () => {
      active = false;
      listener.then((handle) => handle.remove()).catch(() => {});
    };
  }, [openUrl]);

  useEffect(() => {
    if (!linkError) return;
    const timer = setTimeout(() => setLinkError(null), 6000);
    return () => clearTimeout(timer);
  }, [linkError]);

  const finishPick = (device: PairedDevice | null) => {
    const current = pickerRef.current;
    setPicker(null);
    current?.resolve(device);
  };

  return (
    <div className="app-shell">
      <InklessConsole
        key={link.id}
        connection={connection}
        initialTool={link.tool}
        initialDesign={link.design}
        showAgentPanel={false}
      />
      {picker && (
        <div className="device-picker-backdrop" role="dialog" aria-modal="true" aria-label="Choose a Bluetooth printer">
          <div className="device-picker-card">
            <h2>Choose your printer</h2>
            <p className="device-picker-hint">
              Pick the paired Bluetooth device for {picker.printerId === "hp6" ? "HP6-C" : picker.printerId === "jd166" ? "JD-166" : "PM290"}.
            </p>
            <div className="device-picker-list">
              {picker.devices.map((device) => (
                <button
                  key={device.address}
                  type="button"
                  className="device-picker-row"
                  onClick={() => finishPick(device)}
                >
                  <span className="device-picker-name">{device.name || "Unnamed device"}</span>
                  <span className="device-picker-addr">{device.address}</span>
                </button>
              ))}
            </div>
            <div className="device-picker-actions">
              <button type="button" className="btn small" onClick={() => finishPick(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {linkError && (
        <div className="toast" role="alert" onClick={() => setLinkError(null)}>
          {linkError}
        </div>
      )}
    </div>
  );
}
