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

const OBSERVER_URL = process.env["OBSERVE_GRAPH_URL"] ?? "";
const INSTANCE_ID = process.env["OBSERVE_INSTANCE_ID"] ?? `inst_${os.hostname()}`;
const ENABLED = Boolean(OBSERVER_URL);

/** Fire-and-forget POST/PATCH — never throws, never blocks. Returns a promise that resolves
 *  (or rejects-then-catches to void) when the request completes. Callers that need ordering
 *  can chain on the returned promise; callers that don't can ignore it. */
function emit(path: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<void> {
  if (!ENABLED) {
    return Promise.resolve();
  }
  return fetch(`${OBSERVER_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
    .then(() => {})
    .catch(() => {}); // backend being down must never affect openclaw
}

export function registerInstance(): void {
  if (!ENABLED) {
    return;
  }
  const payload: InstancePayload = {
    instance_id: INSTANCE_ID,
    name: os.hostname(),
    host: "127.0.0.1",
    port: 0,
    environment:
      (process.env["NODE_ENV"] as "development" | "production" | "staging" | undefined) ??
      "development",
    os: process.platform,
    arch: process.arch,
    zeroclaw_version: process.env["npm_package_version"] ?? null,
  };
  void emit("/instances", payload);
}

export function startHeartbeat(): void {
  if (!ENABLED) {
    return;
  }
  // .unref() so the timer never prevents process exit
  setInterval(() => {
    void emit(`/instances/${INSTANCE_ID}/heartbeat`, {}, "PATCH");
  }, 30_000).unref();
}

/** Returns a promise so callers can chain dependent requests (e.g. task after session). */
export function emitSessionStart(payload: SessionStartPayload): Promise<void> {
  return emit("/sessions", payload);
}

export function emitSessionEnd(sessionId: string, payload: SessionEndPayload): void {
  void emit(`/sessions/${sessionId}`, payload, "PATCH");
}

/** Returns a promise so callers can chain dependent requests (e.g. action after task). */
export function emitTaskStart(payload: TaskStartPayload): Promise<void> {
  return emit("/tasks", payload);
}

export function emitTaskEnd(taskId: string, payload: TaskEndPayload): void {
  void emit(`/tasks/${taskId}`, payload, "PATCH");
}

export function emitAction(payload: ActionPayload): void {
  void emit("/actions", payload);
}

export function getInstanceId(): string {
  return INSTANCE_ID;
}

export function generateObserverId(): string {
  return randomUUID();
}

export function isObserverEnabled(): boolean {
  return ENABLED;
}

/** Fetch all task templates so callers can search for a matching slug. */
export async function fetchTemplates(): Promise<{ template_id: string; title: string }[]> {
  if (!ENABLED) {
    return [];
  }
  try {
    const res = await fetch(`${OBSERVER_URL}/templates`, {
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      return [];
    }
    return (await res.json()) as { template_id: string; title: string }[];
  } catch {
    return [];
  }
}
