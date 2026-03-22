import { describe, expect, it, vi } from "vitest";
import { hydrateEnvAndSetupObserver, tryHandleRootHelpFastPath } from "./entry.js";

describe("entry root help fast path", () => {
  it("renders root help without importing the full program", () => {
    const outputRootHelpMock = vi.fn();

    const handled = tryHandleRootHelpFastPath(["node", "openclaw", "--help"], {
      outputRootHelp: outputRootHelpMock,
    });

    expect(handled).toBe(true);
    expect(outputRootHelpMock).toHaveBeenCalledTimes(1);
  });

  it("ignores non-root help invocations", () => {
    const outputRootHelpMock = vi.fn();

    const handled = tryHandleRootHelpFastPath(["node", "openclaw", "status", "--help"], {
      outputRootHelp: outputRootHelpMock,
    });

    expect(handled).toBe(false);
    expect(outputRootHelpMock).not.toHaveBeenCalled();
  });

  it("loads dotenv before setting up the observer", () => {
    const calls: string[] = [];
    let seenObserverUrl: string | undefined;

    hydrateEnvAndSetupObserver({
      loadDotEnv: () => {
        calls.push("dotenv");
        process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
      },
      setupObserver: () => {
        calls.push("observer");
        seenObserverUrl = process.env.OBSERVE_GRAPH_URL;
      },
    });

    expect(calls).toEqual(["dotenv", "observer"]);
    expect(seenObserverUrl).toBe("http://localhost:8000");
  });
});
