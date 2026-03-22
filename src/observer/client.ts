import { randomUUID } from "node:crypto";
import os from "node:os";
import type {
  ActionPayload,
  InstancePayload,
  SessionEndPayload,
  SessionStartPayload,
  TaskEndPayload,
  TaskStartPayload,
} from "./types.js";

function isTruthy(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  switch (value.trim().toLowerCase()) {
    case "1":
    case "true":
    case "yes":
    case "on":
      return true;
    default:
      return false;
  }
}

function getObserverUrl(): string {
  return (process.env["OBSERVE_GRAPH_URL"] ?? "").trim();
}

function getObserverDebugEnabled(): boolean {
  return isTruthy(process.env["OBSERVE_DEBUG"]);
}

function debugLog(message: string): void {
  if (!getObserverDebugEnabled()) {
    return;
  }
  console.warn(`[observer] ${message}`);
}

function buildObserverRequestUrl(path: string): string {
  return `${getObserverUrl().replace(/\/+$/, "")}${path}`;
}

const pendingObserverRequests = new Set<Promise<void>>();

function trackPendingObserverRequest(request: Promise<void>): Promise<void> {
  pendingObserverRequests.add(request);
  void request.finally(() => {
    pendingObserverRequests.delete(request);
  });
  return request;
}

/** Fire-and-forget POST/PATCH — never throws, never blocks. Returns a promise that resolves
 *  (or rejects-then-catches to void) when the request completes. Callers that need ordering
 *  can chain on the returned promise; callers that don't can ignore it. */
function emit(path: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<void> {
  if (!isObserverEnabled()) {
    return Promise.resolve();
  }
  const request = fetch(buildObserverRequestUrl(path), {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
    .then(async (response) => {
      if (!response.ok) {
        debugLog(
          `request failed: ${method} ${path} -> ${response.status} ${response.statusText || "unknown"}`,
        );
      }
    })
    .catch((error: unknown) => {
      debugLog(
        `request error: ${method} ${path} -> ${error instanceof Error ? error.message : String(error)}`,
      );
    }); // backend being down must never affect openclaw
  return trackPendingObserverRequest(request);
}

export function registerInstance(overrides: Partial<InstancePayload> = {}): void {
  if (!isObserverEnabled()) {
    return;
  }
  const payload: InstancePayload = {
    instance_id: getInstanceId(),
    name: os.hostname(),
    host: "127.0.0.1",
    port: 0,
    environment:
      (process.env["NODE_ENV"] as "development" | "production" | "staging" | undefined) ??
      "development",
    os: process.platform,
    arch: process.arch,
    zeroclaw_version: process.env["npm_package_version"] ?? null,
    ...overrides,
  };
  void emit("/instances", payload);
}

export function startHeartbeat(): void {
  if (!isObserverEnabled()) {
    return;
  }
  // .unref() so the timer never prevents process exit
  setInterval(() => {
    void emit(`/instances/${getInstanceId()}/heartbeat`, {}, "PATCH");
  }, 30_000).unref();
}

/** Returns a promise so callers can chain dependent requests (e.g. task after session). */
export function emitSessionStart(payload: SessionStartPayload): Promise<void> {
  return emit("/sessions", payload);
}

export function emitSessionEnd(sessionId: string, payload: SessionEndPayload): Promise<void> {
  return emit(`/sessions/${sessionId}`, payload, "PATCH");
}

/** Returns a promise so callers can chain dependent requests (e.g. action after task). */
export function emitTaskStart(payload: TaskStartPayload): Promise<void> {
  return emit("/tasks", payload);
}

export function emitTaskEnd(taskId: string, payload: TaskEndPayload): Promise<void> {
  return emit(`/tasks/${taskId}`, payload, "PATCH");
}

export function emitAction(payload: ActionPayload): Promise<void> {
  return emit("/actions", payload);
}

export function getInstanceId(): string {
  return (process.env["OBSERVE_INSTANCE_ID"] ?? "").trim() || `inst_${os.hostname()}`;
}

export function generateObserverId(): string {
  return randomUUID();
}

export function isObserverEnabled(): boolean {
  return getObserverUrl().length > 0;
}

/** Fetch all task templates so callers can search for a matching slug. */
export async function fetchTemplates(): Promise<{ template_id: string; title: string }[]> {
  if (!isObserverEnabled()) {
    return [];
  }
  try {
    const res = await fetch(buildObserverRequestUrl("/templates"), {
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      debugLog(`request failed: GET /templates -> ${res.status} ${res.statusText || "unknown"}`);
      return [];
    }
    return (await res.json()) as { template_id: string; title: string }[];
  } catch (error) {
    debugLog(
      `request error: GET /templates -> ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

export async function flushObserver(timeoutMs = 2_000): Promise<void> {
  if (pendingObserverRequests.size === 0) {
    return;
  }
  const pendingSnapshot = [...pendingObserverRequests];
  const settlePending = Promise.allSettled(pendingSnapshot).then(() => undefined);
  if (timeoutMs <= 0) {
    await settlePending;
    return;
  }
  await Promise.race([
    settlePending,
    new Promise<void>((resolve) => {
      setTimeout(() => {
        debugLog(`flush timed out with ${String(pendingObserverRequests.size)} pending request(s)`);
        resolve();
      }, timeoutMs).unref();
    }),
  ]);
}
