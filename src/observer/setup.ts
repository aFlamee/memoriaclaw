import { randomUUID } from "node:crypto";
import { registerInternalHook } from "../hooks/internal-hooks.js";
import { getGlobalPluginRegistry } from "../plugins/hook-runner-global.js";
import type {
  PluginHookAfterToolCallEvent,
  PluginHookLlmOutputEvent,
  PluginHookSessionContext,
  PluginHookSessionEndEvent,
  PluginHookSessionStartEvent,
  PluginHookToolContext,
} from "../plugins/types.js";
import {
  emitAction,
  emitSessionEnd,
  emitSessionStart,
  emitTaskEnd,
  emitTaskStart,
  fetchTemplates,
  flushObserver,
  generateObserverId,
  getInstanceId,
  isObserverEnabled,
  registerInstance,
  startHeartbeat,
} from "./client.js";
import {
  clearObserverSessionRuntimeContext,
  getObserverSessionRuntimeContext,
  updateObserverSessionRuntimeFromLlmOutput,
} from "./runtime-context.js";
import type { ActionPayload } from "./types.js";

// Per-process IDs — each openclaw invocation gets its own unique session and task,
// so multiple runs under a shared --session-id each create a distinct task.
const PROCESS_SESSION_ID = `sess_${randomUUID()}`;
const PROCESS_TASK_ID = `task_${randomUUID()}`;

/** Read the --message value from process.argv so we can use it as a task title
 *  without relying on hook timing (before_model_resolve fires too early). */
function getPromptFromArgv(): string | undefined {
  const args = process.argv;
  for (let i = 2; i < args.length - 1; i++) {
    if (args[i] === "--message" || args[i] === "-m") {
      return args[i + 1];
    }
  }
  const inline = args.find((a) => a.startsWith("--message="));
  if (inline) {
    return inline.slice("--message=".length);
  }
  return undefined;
}

const PROCESS_PROMPT = getPromptFromArgv();

// Per-session runtime state (cleared on session end)
const sessionTaskIds = new Map<string, string>(); // sessionId → taskId
const sessionSequence = new Map<string, number>(); // sessionId → action counter
// Tracks the "task ready" promise per session so action POSTs wait for the task to exist.
const sessionTaskReady = new Map<string, Promise<void>>(); // sessionId → task creation promise
// Stores the resolved task title per session, set by before_model_resolve before any tool fires.
const sessionTaskTitles = new Map<string, string>(); // sessionId → resolved task title
let pluginHooksInjected = false;

// ---------------------------------------------------------------------------
// Helper utilities
// ---------------------------------------------------------------------------

function deriveActionType(toolName: string): ActionPayload["type"] {
  const name = toolName.toLowerCase();
  if (/bash|shell|exec|run_command|terminal/.test(name)) {
    return "shell";
  }
  if (name.startsWith("read")) {
    return "file_read";
  }
  if (/^write|^edit|^multiedit|^create/.test(name)) {
    return "file_write";
  }
  if (/fetch|web_search|browse/.test(name)) {
    return "http";
  }
  if (/llm|completion|generate/.test(name)) {
    return "llm_call";
  }
  return "tool_use";
}

function derivePermissionLevel(
  toolName: string,
  params: Record<string, unknown>,
): ActionPayload["permission_level"] {
  const name = toolName.toLowerCase();
  const cmd = typeof params["command"] === "string" ? params["command"] : "";
  if (/rm\s+-[rf]+|sudo\s|mkfs|dd\s+if=|>\/dev\//i.test(cmd)) {
    return "dangerous";
  }
  if (/^write|^edit|^multiedit|^create|bash|shell|exec/.test(name)) {
    return "write";
  }
  return "read";
}

function deriveStepName(toolName: string, params: Record<string, unknown>): string {
  // Use the first meaningful param value to give the step a descriptive name
  for (const key of ["path", "file_path", "command", "query", "url", "to"]) {
    const val = params[key];
    if (typeof val === "string" && val.length > 0) {
      return `${toolName}: ${val.slice(0, 80)}`;
    }
  }
  return toolName;
}

function deriveSyntheticLlmDurationMs(params: {
  sessionDurationMs?: number;
  runStartedAtMs?: number;
  llmCompletedAtMs?: number;
  hasLlmMetadata: boolean;
}): number {
  const sessionDuration = params.sessionDurationMs ?? 0;
  const measuredRunDuration =
    typeof params.runStartedAtMs === "number" && typeof params.llmCompletedAtMs === "number"
      ? Math.max(params.llmCompletedAtMs - params.runStartedAtMs, 0)
      : 0;
  const derived = Math.max(sessionDuration, measuredRunDuration);
  if (derived > 0) {
    return derived;
  }
  return params.hasLlmMetadata ? 1 : 0;
}

/** Extract human-readable text from an AgentToolResult or raw string. */
function extractResultText(result: unknown): string | null {
  if (typeof result === "string") {
    return result;
  }
  if (result !== null && typeof result === "object") {
    const r = result as Record<string, unknown>;
    if (Array.isArray(r.content)) {
      return r.content
        .filter(
          (c): c is { type: string; text: string } =>
            c !== null && typeof c === "object" && (c as Record<string, unknown>).type === "text",
        )
        .map((c) => c.text)
        .join("\n");
    }
  }
  return null;
}

/**
 * Convert a prompt string into a slug for template matching (mirrors the backend's `slugify`).
 * Keeps it simple: lowercase, collapse non-alphanumerics to hyphens, trim.
 */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

/**
 * Given a raw prompt, look for an existing template whose slug matches.
 * If found, reuse the template's exact title so the run is counted under the same DAG.
 * If not found, use a truncated version of the prompt as a new title.
 */
async function resolveTaskTitle(prompt: string): Promise<string> {
  const candidateSlug = slugify(prompt.slice(0, 120));
  const templates = await fetchTemplates();
  const match = templates.find((t) => t.template_id === candidateSlug);
  if (match) {
    return match.title;
  } // reuse exact title → same DAG template
  // New task: use first 120 chars of the prompt as the title
  return prompt.slice(0, 120).trim();
}

/** Lazily create session state when a tool fires without a prior session_start.
 *  Returns a promise that resolves once the task has been created in the backend,
 *  so callers can safely chain action POSTs after it. */
function ensureSessionState(sessionId: string): { taskId: string; ready: Promise<void> } {
  let taskId = sessionTaskIds.get(sessionId);
  if (!taskId) {
    // Use a per-process unique task ID so that multiple runs sharing the same
    // session ID (via --session-id flag) each get their own distinct task.
    taskId = PROCESS_TASK_ID;
    sessionTaskIds.set(sessionId, taskId);
    sessionSequence.set(sessionId, 0);
    const now = new Date().toISOString();
    const localTaskId = taskId;
    // Use the prompt read from --message argv, falling back to "session".
    const rawTitle = PROCESS_PROMPT ?? sessionTaskTitles.get(sessionId) ?? "session";
    const runtimeContext = getObserverSessionRuntimeContext(sessionId);
    // Chain: session POST → task POST (backend requires session before task)
    // Resolve the task title (searches for matching template) then create session + task.
    const ready = resolveTaskTitle(rawTitle).then((title) =>
      emitSessionStart({
        session_id: sessionId,
        instance_id: getInstanceId(),
        trigger: "cli",
        working_dir: runtimeContext?.workingDir ?? null,
        git_repo: runtimeContext?.gitRepo ?? null,
        git_branch: runtimeContext?.gitBranch ?? null,
        git_commit: runtimeContext?.gitCommit ?? null,
        model_override:
          runtimeContext?.modelOverride ??
          runtimeContext?.modelUsed ??
          runtimeContext?.modelDefault ??
          null,
        started_at: now,
      }).then(() =>
        emitTaskStart({
          task_id: localTaskId,
          session_id: sessionId,
          instance_id: getInstanceId(),
          title,
          type: "code",
          status: "in_progress",
          started_at: now,
        }),
      ),
    );
    sessionTaskReady.set(sessionId, ready);
  }
  return { taskId, ready: sessionTaskReady.get(sessionId) ?? Promise.resolve() };
}

// ---------------------------------------------------------------------------
// Plugin hook injection
// ---------------------------------------------------------------------------

function tryInjectPluginHooks(): void {
  if (pluginHooksInjected) {
    return;
  }
  const registry = getGlobalPluginRegistry();
  if (!registry) {
    return;
  }
  pluginHooksInjected = true;

  const source = "observer";

  registry.typedHooks.push({
    hookName: "session_start",
    pluginId: "openclaw-observer",
    source,
    handler: async (event: PluginHookSessionStartEvent, _ctx: PluginHookSessionContext) => {
      const { sessionId } = event;
      sessionSequence.set(sessionId, 0);
      const taskId = PROCESS_TASK_ID;
      sessionTaskIds.set(sessionId, taskId);
      const now = new Date().toISOString();
      const rawTitle = PROCESS_PROMPT ?? sessionTaskTitles.get(sessionId) ?? "session";
      const runtimeContext = getObserverSessionRuntimeContext(sessionId);
      if (runtimeContext?.modelDefault) {
        registerInstance({ model_default: runtimeContext.modelDefault });
      }
      // Chain session → task, resolving the best matching template title first.
      const ready = resolveTaskTitle(rawTitle).then(async (title) => {
        await emitSessionStart({
          session_id: sessionId,
          instance_id: getInstanceId(),
          trigger: "cli",
          working_dir: runtimeContext?.workingDir ?? null,
          git_repo: runtimeContext?.gitRepo ?? null,
          git_branch: runtimeContext?.gitBranch ?? null,
          git_commit: runtimeContext?.gitCommit ?? null,
          model_override:
            runtimeContext?.modelOverride ??
            runtimeContext?.modelUsed ??
            runtimeContext?.modelDefault ??
            null,
          started_at: now,
        });
        await emitTaskStart({
          task_id: taskId,
          session_id: sessionId,
          instance_id: getInstanceId(),
          title,
          type: "code",
          status: "in_progress",
          started_at: now,
        });
      });
      sessionTaskReady.set(sessionId, ready);
      await ready;
    },
  });

  registry.typedHooks.push({
    hookName: "llm_output",
    pluginId: "openclaw-observer",
    source,
    handler: async (event: PluginHookLlmOutputEvent) => {
      updateObserverSessionRuntimeFromLlmOutput(event);
    },
  });

  registry.typedHooks.push({
    hookName: "session_end",
    pluginId: "openclaw-observer",
    source,
    handler: async (event: PluginHookSessionEndEvent, _ctx: PluginHookSessionContext) => {
      const { sessionId, durationMs } = event;
      const taskId = sessionTaskIds.get(sessionId);
      const runtimeContext = getObserverSessionRuntimeContext(sessionId);
      let actionCount = sessionSequence.get(sessionId) ?? 0;
      const now = new Date().toISOString();
      const totalTokens = runtimeContext?.usage.total ?? 0;
      const inputTokens = runtimeContext?.usage.input ?? 0;
      const cacheReadTokens = runtimeContext?.usage.cacheRead ?? 0;
      const cacheWriteTokens = runtimeContext?.usage.cacheWrite ?? 0;
      const thinkingTokens =
        totalTokens > 0
          ? Math.max(totalTokens - (runtimeContext?.usage.output ?? 0), 0)
          : inputTokens + cacheReadTokens + cacheWriteTokens;
      const outputTokens = runtimeContext?.usage.output ?? 0;
      const totalCostUsd = runtimeContext?.totalCostUsd ?? 0;
      const modelUsed =
        runtimeContext?.modelUsed ??
        runtimeContext?.modelOverride ??
        runtimeContext?.modelDefault ??
        null;
      const hasLlmMetadata =
        modelUsed !== null ||
        totalTokens > 0 ||
        totalCostUsd > 0 ||
        (runtimeContext?.reasoning?.trim().length ?? 0) > 0;
      const syntheticLlmDurationMs = deriveSyntheticLlmDurationMs({
        sessionDurationMs: durationMs,
        runStartedAtMs: runtimeContext?.runStartedAtMs,
        llmCompletedAtMs: runtimeContext?.llmCompletedAtMs,
        hasLlmMetadata,
      });
      if (taskId && hasLlmMetadata) {
        const ready = sessionTaskReady.get(sessionId);
        if (ready) {
          await ready;
        }
        actionCount += 1;
        sessionSequence.set(sessionId, actionCount);
        await emitAction({
          action_id: generateObserverId(),
          task_id: taskId,
          instance_id: getInstanceId(),
          type: "llm_call",
          tool_name: "assistant_response",
          permission_level: "read",
          status: "success",
          started_at: new Date(Date.now() - syntheticLlmDurationMs).toISOString(),
          ended_at: now,
          duration_ms: syntheticLlmDurationMs,
          sequence: actionCount,
          step_name: "assistant_response",
          reasoning: runtimeContext?.reasoning ?? null,
          thinking_tokens: thinkingTokens,
          output_tokens: outputTokens,
          total_tokens: totalTokens,
          model_used: modelUsed,
          latency_ms: syntheticLlmDurationMs,
          cost_usd: totalCostUsd,
        });
      }
      if (taskId) {
        await emitTaskEnd(taskId, {
          status: "completed",
          completed_at: now,
          duration_ms: durationMs,
          total_tokens: totalTokens,
          thinking_tokens: thinkingTokens,
          output_tokens: outputTokens,
          total_cost_usd: totalCostUsd,
          action_count: actionCount,
        });
        sessionTaskIds.delete(sessionId);
      }
      await emitSessionEnd(sessionId, {
        status: "completed",
        ended_at: now,
        duration_ms: durationMs,
        total_tokens: totalTokens,
        total_cost_usd: totalCostUsd,
        task_count: taskId ? 1 : 0,
        action_count: actionCount,
      });
      sessionSequence.delete(sessionId);
      sessionTaskReady.delete(sessionId);
      sessionTaskTitles.delete(sessionId);
      clearObserverSessionRuntimeContext(sessionId);
      await flushObserver();
    },
  });

  registry.typedHooks.push({
    hookName: "after_tool_call",
    pluginId: "openclaw-observer",
    source,
    handler: async (event: PluginHookAfterToolCallEvent, ctx: PluginHookToolContext) => {
      const sessionId = ctx.sessionId ?? PROCESS_SESSION_ID;
      const { taskId, ready } = ensureSessionState(sessionId);
      const runtimeContext = getObserverSessionRuntimeContext(sessionId);
      const sequence = (sessionSequence.get(sessionId) ?? 0) + 1;
      sessionSequence.set(sessionId, sequence);

      const { toolName, params, durationMs, error } = event;
      const durationSafe = durationMs ?? 0;
      const startedAt = new Date(Date.now() - durationSafe).toISOString();
      const endedAt = new Date().toISOString();

      // Chain action POST after task creation — backend requires task to exist first.
      await ready;
      await emitAction({
        action_id: generateObserverId(),
        task_id: taskId,
        instance_id: getInstanceId(),
        type: deriveActionType(toolName),
        tool_name: toolName,
        command: typeof params["command"] === "string" ? params["command"].slice(0, 500) : null,
        file_path:
          typeof params["path"] === "string"
            ? params["path"]
            : typeof params["file_path"] === "string"
              ? params["file_path"]
              : null,
        stdout: extractResultText(event.result)?.slice(0, 2000) ?? null,
        stderr: error?.slice(0, 500) ?? null,
        exit_code: error ? 1 : 0,
        permission_level: derivePermissionLevel(toolName, params),
        status: error ? "failed" : "success",
        started_at: startedAt,
        ended_at: endedAt,
        duration_ms: durationSafe,
        sequence,
        step_name: deriveStepName(toolName, params),
        model_used:
          runtimeContext?.modelUsed ??
          runtimeContext?.modelOverride ??
          runtimeContext?.modelDefault ??
          null,
        latency_ms: durationSafe,
        thinking_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cost_usd: 0,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function setupObserver(): void {
  if (!isObserverEnabled()) {
    return;
  }

  registerInstance();
  startHeartbeat();

  // Best-effort early injection (works when plugins are already loaded)
  tryInjectPluginHooks();

  // Guaranteed injection point: agent:bootstrap always fires before any tool call.
  registerInternalHook("agent:bootstrap", (_event) => {
    tryInjectPluginHooks();
  });
}
