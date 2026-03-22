import { describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../config/config.js";
import { createHookRunner } from "../../plugins/hooks.js";
import { createMockPluginRegistry } from "../../plugins/hooks.test-helpers.js";
import { runEmbeddedSessionEndHook, runEmbeddedSessionStartHook } from "./session-hooks.js";

const TEST_CONFIG = {
  agents: {
    main: {},
  },
} as unknown as OpenClawConfig;

describe("embedded session hooks", () => {
  it("runs session_start hooks for embedded runs", async () => {
    const handler = vi.fn();
    const hookRunner = createHookRunner(
      createMockPluginRegistry([{ hookName: "session_start", handler }]),
    );

    await runEmbeddedSessionStartHook({
      hookRunner,
      cfg: TEST_CONFIG,
      sessionId: "sess_embedded",
      sessionKey: "agent:main:embedded",
    });

    expect(handler).toHaveBeenCalledWith(
      {
        sessionId: "sess_embedded",
        sessionKey: "agent:main:embedded",
        resumedFrom: undefined,
      },
      {
        sessionId: "sess_embedded",
        sessionKey: "agent:main:embedded",
        agentId: "main",
      },
    );
  });

  it("runs session_end hooks for embedded runs", async () => {
    const handler = vi.fn();
    const hookRunner = createHookRunner(
      createMockPluginRegistry([{ hookName: "session_end", handler }]),
    );

    await runEmbeddedSessionEndHook({
      hookRunner,
      cfg: TEST_CONFIG,
      sessionId: "sess_embedded",
      sessionKey: "agent:main:embedded",
      messageCount: 7,
    });

    expect(handler).toHaveBeenCalledWith(
      {
        sessionId: "sess_embedded",
        sessionKey: "agent:main:embedded",
        messageCount: 7,
      },
      {
        sessionId: "sess_embedded",
        sessionKey: "agent:main:embedded",
        agentId: "main",
      },
    );
  });
});
