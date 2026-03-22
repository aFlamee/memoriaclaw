import { execFileSync } from "node:child_process";
import { extractAssistantThinking } from "../agents/pi-embedded-utils.js";
import type { PluginHookLlmOutputEvent } from "../plugins/types.js";

export type ObserverRuntimeUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
};

export type ObserverSessionRuntimeContext = {
  sessionId: string;
  agentId?: string;
  runStartedAtMs?: number;
  llmCompletedAtMs?: number;
  workingDir?: string | null;
  gitRepo?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  modelDefault?: string | null;
  modelOverride?: string | null;
  modelUsed?: string | null;
  reasoning?: string | null;
  usage: ObserverRuntimeUsage;
  totalCostUsd: number;
};

const sessionRuntimeState = new Map<string, ObserverSessionRuntimeContext>();

function toFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function toModelLabel(provider?: string | null, model?: string | null): string | null {
  const providerValue = provider?.trim();
  const modelValue = model?.trim();
  if (!providerValue || !modelValue) {
    return null;
  }
  return `${providerValue}/${modelValue}`;
}

function createZeroUsage(): ObserverRuntimeUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
}

function runGit(args: string[], cwd: string): string | null {
  try {
    const value = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function resolveGitMetadata(workingDir?: string | null): {
  gitRepo?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
} {
  if (!workingDir) {
    return {};
  }
  const gitRoot = runGit(["rev-parse", "--show-toplevel"], workingDir);
  if (!gitRoot) {
    return {
      gitRepo: null,
      gitBranch: null,
      gitCommit: null,
    };
  }
  return {
    gitRepo: runGit(["config", "--get", "remote.origin.url"], gitRoot) ?? gitRoot,
    gitBranch: runGit(["rev-parse", "--abbrev-ref", "HEAD"], gitRoot),
    gitCommit: runGit(["rev-parse", "HEAD"], gitRoot),
  };
}

function extractAssistantUsageCostTotal(lastAssistant: unknown): number {
  if (!lastAssistant || typeof lastAssistant !== "object") {
    return 0;
  }
  const usage = (lastAssistant as { usage?: unknown }).usage;
  if (!usage || typeof usage !== "object") {
    return 0;
  }
  const total = toFiniteNumber((usage as { cost?: { total?: unknown } }).cost?.total);
  return total ?? 0;
}

function extractReasoning(lastAssistant: unknown): string | null {
  if (!lastAssistant || typeof lastAssistant !== "object") {
    return null;
  }
  const extracted = extractAssistantThinking(lastAssistant as never).trim();
  return extracted.length > 0 ? extracted : null;
}

function getOrCreateSessionRuntimeContext(sessionId: string): ObserverSessionRuntimeContext {
  const existing = sessionRuntimeState.get(sessionId);
  if (existing) {
    return existing;
  }
  const created: ObserverSessionRuntimeContext = {
    sessionId,
    usage: createZeroUsage(),
    totalCostUsd: 0,
  };
  sessionRuntimeState.set(sessionId, created);
  return created;
}

export function primeObserverSessionRuntimeContext(params: {
  sessionId: string;
  agentId?: string;
  workingDir?: string | null;
  modelDefault?: string | null;
  modelOverride?: string | null;
}): void {
  const context = getOrCreateSessionRuntimeContext(params.sessionId);
  context.agentId = params.agentId ?? context.agentId;
  context.runStartedAtMs ??= Date.now();
  context.workingDir = params.workingDir ?? context.workingDir ?? null;
  context.modelDefault = params.modelDefault ?? context.modelDefault ?? null;
  context.modelOverride = params.modelOverride ?? context.modelOverride ?? null;
  if (context.workingDir && context.gitRepo === undefined) {
    Object.assign(context, resolveGitMetadata(context.workingDir));
  }
}

export function updateObserverSessionRuntimeFromLlmOutput(
  event: Pick<
    PluginHookLlmOutputEvent,
    "sessionId" | "provider" | "model" | "lastAssistant" | "usage"
  >,
): void {
  const context = getOrCreateSessionRuntimeContext(event.sessionId);
  context.llmCompletedAtMs = Date.now();
  context.modelUsed = toModelLabel(event.provider, event.model);
  context.modelOverride = context.modelUsed ?? context.modelOverride ?? null;
  context.reasoning = extractReasoning(event.lastAssistant) ?? context.reasoning ?? null;

  const input = toFiniteNumber(event.usage?.input) ?? 0;
  const output = toFiniteNumber(event.usage?.output) ?? 0;
  const cacheRead = toFiniteNumber(event.usage?.cacheRead) ?? 0;
  const cacheWrite = toFiniteNumber(event.usage?.cacheWrite) ?? 0;
  const fallbackTotal = input + output + cacheRead + cacheWrite;
  context.usage = {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: toFiniteNumber(event.usage?.total) ?? fallbackTotal,
  };
  context.totalCostUsd = extractAssistantUsageCostTotal(event.lastAssistant);
}

export function getObserverSessionRuntimeContext(
  sessionId: string,
): ObserverSessionRuntimeContext | undefined {
  return sessionRuntimeState.get(sessionId);
}

export function clearObserverSessionRuntimeContext(sessionId: string): void {
  sessionRuntimeState.delete(sessionId);
}

export function resetObserverSessionRuntimeContext(): void {
  sessionRuntimeState.clear();
}
