import {
  buildSessionEndHookPayload,
  buildSessionStartHookPayload,
} from "../../auto-reply/reply/session-hooks.js";
import type { OpenClawConfig } from "../../config/config.js";
import type { HookRunner } from "../../plugins/hooks.js";

export async function runEmbeddedSessionStartHook(params: {
  hookRunner: HookRunner | null | undefined;
  cfg?: OpenClawConfig;
  sessionId: string;
  sessionKey: string;
}): Promise<void> {
  if (!params.hookRunner?.hasHooks("session_start")) {
    return;
  }
  const payload = buildSessionStartHookPayload({
    sessionId: params.sessionId,
    sessionKey: params.sessionKey,
    cfg: params.cfg ?? {},
  });
  await params.hookRunner.runSessionStart(payload.event, payload.context);
}

export async function runEmbeddedSessionEndHook(params: {
  hookRunner: HookRunner | null | undefined;
  cfg?: OpenClawConfig;
  sessionId: string;
  sessionKey: string;
  messageCount?: number;
}): Promise<void> {
  if (!params.hookRunner?.hasHooks("session_end")) {
    return;
  }
  const payload = buildSessionEndHookPayload({
    sessionId: params.sessionId,
    sessionKey: params.sessionKey,
    cfg: params.cfg ?? {},
    messageCount: params.messageCount,
  });
  await params.hookRunner.runSessionEnd(payload.event, payload.context);
}
