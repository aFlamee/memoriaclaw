import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emitSessionStart, flushObserver, getInstanceId, isObserverEnabled } from "./client.js";

const ORIGINAL_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

afterEach(() => {
  restoreEnv();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("observer/client", () => {
  it("reads observer enablement and instance id from the current runtime env", () => {
    vi.spyOn(os, "hostname").mockReturnValue("runtime-host");

    delete process.env.OBSERVE_GRAPH_URL;
    delete process.env.OBSERVE_INSTANCE_ID;
    expect(isObserverEnabled()).toBe(false);
    expect(getInstanceId()).toBe("inst_runtime-host");

    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    process.env.OBSERVE_INSTANCE_ID = "inst_runtime_override";
    expect(isObserverEnabled()).toBe(true);
    expect(getInstanceId()).toBe("inst_runtime_override");
  });

  it("does not throw when observer transport fails and emits debug warnings when requested", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    process.env.OBSERVE_DEBUG = "1";

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("oops", { status: 500, statusText: "Internal Server Error" }),
      )
      .mockRejectedValueOnce(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      emitSessionStart({
        session_id: "sess_debug",
        instance_id: "inst_debug",
        trigger: "cli",
      }),
    ).resolves.toBeUndefined();

    await expect(
      emitSessionStart({
        session_id: "sess_debug_2",
        instance_id: "inst_debug",
        trigger: "cli",
      }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[0]?.[0]).toContain("request failed: POST /sessions -> 500");
    expect(warnSpy.mock.calls[1]?.[0]).toContain("request error: POST /sessions -> network down");
  });

  it("flushes pending observer requests before returning", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";

    let resolveFetch: (() => void) | undefined;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = () => resolve(new Response(null, { status: 201 }));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const emitPromise = emitSessionStart({
      session_id: "sess_flush",
      instance_id: "inst_flush",
      trigger: "cli",
    });
    const flushPromise = flushObserver();

    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch?.();

    await expect(emitPromise).resolves.toBeUndefined();
    await expect(flushPromise).resolves.toBeUndefined();
  });
});
