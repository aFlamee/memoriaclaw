import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInternalHookEvent,
  clearInternalHooks,
  triggerInternalHook,
} from "../hooks/internal-hooks.js";
import { createMockPluginRegistry } from "../plugins/hooks.test-helpers.js";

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

async function importObserverSetupModule() {
  return import("./setup.js");
}

async function importHookRunnerGlobalModule() {
  return import("../plugins/hook-runner-global.js");
}

async function importRuntimeContextModule() {
  return import("./runtime-context.js");
}

function requestBodyToJsonString(body: RequestInit["body"]): string {
  if (body == null) {
    return "{}";
  }
  if (typeof body === "string") {
    return body;
  }
  return JSON.stringify(body);
}

function getRequestBodies(
  fetchMock: ReturnType<typeof vi.fn>,
  path: string,
): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter((call) => String(call[0]).includes(path))
    .map((call) => JSON.parse(requestBodyToJsonString((call[1] as RequestInit | undefined)?.body)));
}

afterEach(async () => {
  restoreEnv();
  clearInternalHooks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  const hookRunnerGlobal = await importHookRunnerGlobalModule();
  hookRunnerGlobal.resetGlobalHookRunner();
  const runtimeContext = await importRuntimeContextModule();
  runtimeContext.resetObserverSessionRuntimeContext();
  vi.resetModules();
});

describe("observer/setup", () => {
  it("injects observer hooks immediately when the global registry is already initialized", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 201 })));
    vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<
      typeof setInterval
    >);

    const hookRunnerGlobal = await importHookRunnerGlobalModule();
    hookRunnerGlobal.initializeGlobalHookRunner(createMockPluginRegistry([]));

    const observerSetup = await importObserverSetupModule();
    observerSetup.setupObserver();

    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("session_start")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("session_end")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("after_tool_call")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("llm_output")).toBe(true);
  });

  it("injects observer hooks on agent bootstrap when setup runs before plugin initialization", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 201 })));
    vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<
      typeof setInterval
    >);

    const observerSetup = await importObserverSetupModule();
    observerSetup.setupObserver();

    const hookRunnerGlobal = await importHookRunnerGlobalModule();
    hookRunnerGlobal.initializeGlobalHookRunner(createMockPluginRegistry([]));

    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("after_tool_call")).toBe(false);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("llm_output")).toBe(false);

    await triggerInternalHook(
      createInternalHookEvent("agent", "bootstrap", "session:test", {
        workspaceDir: "/tmp/workspace",
        bootstrapFiles: [],
      }),
    );

    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("session_start")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("session_end")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("after_tool_call")).toBe(true);
    expect(hookRunnerGlobal.getGlobalHookRunner()?.hasHooks("llm_output")).toBe(true);
  });

  it("uses the local runtime context to enrich session and tool payloads", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<
      typeof setInterval
    >);

    const hookRunnerGlobal = await importHookRunnerGlobalModule();
    hookRunnerGlobal.initializeGlobalHookRunner(createMockPluginRegistry([]));

    const observerSetup = await importObserverSetupModule();
    observerSetup.setupObserver();

    const runtimeContext = await importRuntimeContextModule();
    runtimeContext.primeObserverSessionRuntimeContext({
      sessionId: "sess_local",
      agentId: "main",
      workingDir: "/tmp/workspace",
      modelDefault: "openai/gpt-5.4",
      modelOverride: "openai/gpt-5.4",
    });

    const runner = hookRunnerGlobal.getGlobalHookRunner();
    await runner?.runSessionStart(
      {
        sessionId: "sess_local",
      },
      {
        sessionId: "sess_local",
        agentId: "main",
      },
    );
    await runner?.runAfterToolCall(
      {
        toolName: "exec_command",
        params: { command: "pwd" },
        durationMs: 42,
        result: "ok",
      },
      {
        sessionId: "sess_local",
        agentId: "main",
        toolName: "exec_command",
      },
    );

    const instanceBodies = getRequestBodies(fetchMock, "/instances");
    const sessionBodies = getRequestBodies(fetchMock, "/sessions");
    const actionBodies = getRequestBodies(fetchMock, "/actions");

    expect(instanceBodies.some((body) => body.model_default === "openai/gpt-5.4")).toBe(true);
    expect(sessionBodies.at(-1)).toMatchObject({
      session_id: "sess_local",
      working_dir: "/tmp/workspace",
      model_override: "openai/gpt-5.4",
    });
    expect(actionBodies.at(-1)).toMatchObject({
      tool_name: "exec_command",
      model_used: "openai/gpt-5.4",
      latency_ms: 42,
      total_tokens: 0,
      cost_usd: 0,
    });
  });

  it("emits a synthetic llm action and totals for local runs on session end", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<
      typeof setInterval
    >);

    const hookRunnerGlobal = await importHookRunnerGlobalModule();
    hookRunnerGlobal.initializeGlobalHookRunner(createMockPluginRegistry([]));

    const observerSetup = await importObserverSetupModule();
    observerSetup.setupObserver();

    const runtimeContext = await importRuntimeContextModule();
    runtimeContext.primeObserverSessionRuntimeContext({
      sessionId: "sess_llm",
      agentId: "main",
      workingDir: "/tmp/workspace",
      modelDefault: "openai/gpt-5.4",
      modelOverride: "openai/gpt-5.4",
    });

    const runner = hookRunnerGlobal.getGlobalHookRunner();
    await runner?.runSessionStart(
      {
        sessionId: "sess_llm",
      },
      {
        sessionId: "sess_llm",
        agentId: "main",
      },
    );
    await runner?.runLlmOutput(
      {
        runId: "run_local",
        sessionId: "sess_llm",
        provider: "openai",
        model: "gpt-5.4",
        assistantTexts: ["Done"],
        lastAssistant: {
          content: [{ type: "thinking", thinking: "Inspecting files" }],
          usage: {
            input: 100,
            output: 50,
            total: 150,
            cost: { total: 0.123 },
          },
        },
        usage: {
          input: 100,
          output: 50,
          total: 150,
        },
      },
      {
        sessionId: "sess_llm",
        agentId: "main",
      } as never,
    );
    await runner?.runSessionEnd(
      {
        sessionId: "sess_llm",
        messageCount: 3,
        durationMs: 250,
      },
      {
        sessionId: "sess_llm",
        agentId: "main",
      },
    );

    const actionBodies = getRequestBodies(fetchMock, "/actions");
    const taskPatchBodies = getRequestBodies(fetchMock, "/tasks/");
    const sessionPatchBodies = getRequestBodies(fetchMock, "/sessions/sess_llm");
    const llmAction = actionBodies.find((body) => body.type === "llm_call");

    expect(llmAction).toMatchObject({
      tool_name: "assistant_response",
      model_used: "openai/gpt-5.4",
      latency_ms: 250,
      thinking_tokens: 100,
      output_tokens: 50,
      total_tokens: 150,
      cost_usd: 0.123,
      reasoning: "Inspecting files",
    });
    expect(llmAction?.command).toBeUndefined();
    expect(llmAction?.file_path).toBeUndefined();
    expect(llmAction?.stdout).toBeUndefined();
    expect(llmAction?.stderr).toBeUndefined();
    expect(llmAction?.exit_code).toBeUndefined();
    expect(taskPatchBodies.at(-1)).toMatchObject({
      total_tokens: 150,
      output_tokens: 50,
      total_cost_usd: 0.123,
      action_count: 1,
    });
    expect(sessionPatchBodies.at(-1)).toMatchObject({
      total_tokens: 150,
      total_cost_usd: 0.123,
      task_count: 1,
      action_count: 1,
    });
  });

  it("ensures local synthetic llm actions do not stay at zero duration", async () => {
    process.env.OBSERVE_GRAPH_URL = "http://localhost:8000";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<
      typeof setInterval
    >);

    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValueOnce(10_000).mockReturnValueOnce(10_123).mockReturnValue(10_500);

    const hookRunnerGlobal = await importHookRunnerGlobalModule();
    hookRunnerGlobal.initializeGlobalHookRunner(createMockPluginRegistry([]));

    const observerSetup = await importObserverSetupModule();
    observerSetup.setupObserver();

    const runtimeContext = await importRuntimeContextModule();
    runtimeContext.primeObserverSessionRuntimeContext({
      sessionId: "sess_duration",
      agentId: "main",
      workingDir: "/tmp/workspace",
      modelDefault: "openai/gpt-5.4",
      modelOverride: "openai/gpt-5.4",
    });

    const runner = hookRunnerGlobal.getGlobalHookRunner();
    await runner?.runSessionStart(
      { sessionId: "sess_duration" },
      { sessionId: "sess_duration", agentId: "main" },
    );
    await runner?.runLlmOutput(
      {
        runId: "run_duration",
        sessionId: "sess_duration",
        provider: "openai",
        model: "gpt-5.4",
        assistantTexts: ["Done"],
        lastAssistant: {
          usage: {
            input: 10,
            output: 5,
            total: 15,
            cost: { total: 0.001 },
          },
        },
        usage: {
          input: 10,
          output: 5,
          total: 15,
        },
      },
      { sessionId: "sess_duration", agentId: "main" } as never,
    );
    await runner?.runSessionEnd(
      {
        sessionId: "sess_duration",
        messageCount: 1,
        durationMs: 0,
      },
      {
        sessionId: "sess_duration",
        agentId: "main",
      },
    );

    const actionBodies = getRequestBodies(fetchMock, "/actions");
    const llmAction = actionBodies.find((body) => body.type === "llm_call");
    expect(llmAction?.duration_ms).toBe(123);
    expect(llmAction?.latency_ms).toBe(123);
    expect(llmAction?.reasoning ?? null).toBeNull();
  });
});
