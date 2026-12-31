import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sanitizeForDisplay } from "./grants.ts";
import { assertCanRead, assertCanWrite, type PathPolicy } from "./policy.ts";

const CWD_DEFAULT_READERS = new Set(["grep", "find", "ls"]);
const READERS = new Set(["read", ...CWD_DEFAULT_READERS]);
const WRITERS = new Set(["write", "edit"]);

/** Only the outside-roots block teaches the agent how to ask (FR11). */
const OUTSIDE_ROOTS = "outside allowed roots";
const REQUEST_ACCESS_HINT = " (call seatbelt_request_access to ask the user)";

export interface ToolGuardState {
  isActive(): boolean;
  getPolicy(): PathPolicy | undefined;
}

export function registerToolGuard(pi: ExtensionAPI, state: ToolGuardState): void {
  pi.on("tool_call", (event, ctx) => {
    if (!state.isActive()) return;

    const mode = READERS.has(event.toolName) ? "read" : WRITERS.has(event.toolName) ? "write" : undefined;
    if (!mode) return;

    try {
      const policy = requirePolicy(state);
      const input = event.input as { path?: unknown };
      const target = CWD_DEFAULT_READERS.has(event.toolName) && !("path" in input) ? ctx.cwd : input.path;
      if (typeof target !== "string" || target.trim().length === 0) {
        throw new Error(`seatbelt policy blocked ${event.toolName}: missing or invalid path`);
      }

      if (mode === "read") assertCanRead(target, policy);
      else assertCanWrite(target, policy);
    } catch (error) {
      return { block: true, reason: blockReason(error) };
    }
  });
}

/**
 * Sanitized block reason, plus the request-tool hint for the outside-roots case.
 * Deny-rule, invalid-path, and unavailable-policy reasons stay unchanged.
 */
function blockReason(error: unknown): string {
  const reason = sanitizeForDisplay(error instanceof Error ? error.message : String(error));
  return reason.includes(OUTSIDE_ROOTS) ? `${reason}${REQUEST_ACCESS_HINT}` : reason;
}

function requirePolicy(state: ToolGuardState): PathPolicy {
  const policy = state.getPolicy();
  if (!policy) throw new Error("seatbelt policy is unavailable");
  return policy;
}
