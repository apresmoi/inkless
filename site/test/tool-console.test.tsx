// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const consoleProps = vi.hoisted(() => ({ last: null as null | Record<string, any> }));
const browserConnection = vi.hoisted(() => ({ kind: "browser" }));

vi.mock("@inkless/console", () => ({
  createBrowserConnection: vi.fn(() => browserConnection),
  InklessConsole: (props: Record<string, any>) => {
    consoleProps.last = props;
    return null;
  },
}));

import ToolConsole from "../src/components/tools/ToolConsole.tsx";
import { createBrowserConnection } from "@inkless/console";

afterEach(cleanup);

describe("tool pages", () => {
  it("mount the console with the browser connection, no agent panel and the page's tool", () => {
    render(<ToolConsole tool="image" />);
    expect(createBrowserConnection).toHaveBeenCalledTimes(1);
    expect(consoleProps.last).toMatchObject({ connection: browserConnection, initialTool: "image", showAgentPanel: false });
  });

  it("mount the console with the model tool", () => {
    render(<ToolConsole tool="model" />);
    expect(consoleProps.last).toMatchObject({ connection: browserConnection, initialTool: "model", showAgentPanel: false });
  });

  it("follow tab switches in the address bar and the title", () => {
    render(<ToolConsole tool="label" />);
    const replace = vi.spyOn(history, "replaceState");
    consoleProps.last!.onToolChange("model");
    expect(replace).toHaveBeenCalledWith(history.state, "", `${import.meta.env.BASE_URL.replace(/\/$/, "")}/model/`);
    expect(document.title).toBe("3D modeler · inkless");
    consoleProps.last!.onToolChange("blueprint");
    expect(replace).toHaveBeenCalledWith(history.state, "", `${import.meta.env.BASE_URL.replace(/\/$/, "")}/blueprint/`);
    expect(document.title).toBe("Blueprint · inkless");
  });
});
