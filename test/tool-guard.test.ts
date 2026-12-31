import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { buildPolicy, type PathPolicy } from "../src/policy.ts";
import { registerToolGuard, type ToolGuardState } from "../src/tool-guard.ts";

type ToolCallHandler = (event: { toolName: string; input: unknown }, ctx?: { cwd: string }) => unknown;

function captureGuard(state: ToolGuardState): ToolCallHandler {
  let handler: ToolCallHandler | undefined;
  const pi = {
    on(name: string, fn: ToolCallHandler) {
      if (name === "tool_call") handler = fn;
    },
  } as unknown as ExtensionAPI;

  registerToolGuard(pi, state);
  if (!handler) throw new Error("tool_call handler was not registered");
  return handler;
}

function testPolicy(): PathPolicy {
  const root = mkdtempSync(join(tmpdir(), "seatbelt-guard-"));
  return buildPolicy({ readable: [root], writable: [root], denyRead: [join(root, "secret")], denyWrite: [join(root, ".env")] }, root);
}

describe("tool guard", () => {
  it("passes through when inactive", () => {
    const guard = captureGuard({ isActive: () => false, getPolicy: testPolicy });
    expect(guard({ toolName: "read", input: {} })).toBeUndefined();
  });

  it("passes through unguarded tools even with malformed path input", () => {
    const guard = captureGuard({ isActive: () => true, getPolicy: testPolicy });
    expect(guard({ toolName: "bash", input: {} })).toBeUndefined();
    expect(guard({ toolName: "custom", input: { path: 123 } })).toBeUndefined();
  });

  it.each([
    { toolName: "ls", input: {} },
    { toolName: "find", input: { pattern: "draft.txt" } },
    { toolName: "grep", input: { pattern: "edited" } },
  ])("checks the call's cwd when $toolName omits path", (event) => {
    const policy = testPolicy();
    const guard = captureGuard({ isActive: () => true, getPolicy: () => policy });

    expect(guard(event, { cwd: policy.cwd })).toBeUndefined();
    expect(guard(event, { cwd: join(policy.cwd, "secret") })).toMatchObject({ block: true, reason: expect.stringMatching(/denied by/) });
    expect(guard(event, { cwd: tmpdir() })).toMatchObject({ block: true, reason: expect.stringMatching(/outside allowed roots/) });

    const explicit = { ...event, input: { ...event.input, path: "secret" } };
    expect(guard(explicit, { cwd: policy.cwd })).toMatchObject({ block: true, reason: expect.stringMatching(/denied by/) });
  });

  it.each(["read", "write", "edit"])("blocks %s when path is missing", (toolName) => {
    const policy = testPolicy();
    const guard = captureGuard({ isActive: () => true, getPolicy: () => policy });
    expect(guard({ toolName, input: {} }, { cwd: policy.cwd })).toMatchObject({
      block: true,
      reason: expect.stringMatching(/missing or invalid path/),
    });
  });

  it.each(["read", "grep", "find", "ls", "write", "edit"])("blocks %s when an explicit path is invalid", (toolName) => {
    const policy = testPolicy();
    const guard = captureGuard({ isActive: () => true, getPolicy: () => policy });

    for (const path of ["", "   ", null, undefined, 123, ["x"]]) {
      expect(guard({ toolName, input: { path } }, { cwd: policy.cwd })).toMatchObject({
        block: true,
        reason: expect.stringMatching(/missing or invalid path/),
      });
    }
  });

  it("applies read and write policy for valid paths", () => {
    const root = mkdtempSync(join(tmpdir(), "seatbelt-guard-"));
    const policy = buildPolicy({ readable: [root], writable: [root], denyRead: [join(root, "secret")], denyWrite: [join(root, ".env")] }, root);
    const guard = captureGuard({ isActive: () => true, getPolicy: () => policy });

    expect(guard({ toolName: "read", input: { path: join(root, "ok.txt") } })).toBeUndefined();
    expect(guard({ toolName: "write", input: { path: join(root, "ok.txt") } })).toBeUndefined();
    expect(guard({ toolName: "read", input: { path: join(root, "secret", "x") } })).toMatchObject({ block: true, reason: expect.stringMatching(/denied/) });
    expect(guard({ toolName: "write", input: { path: join(root, ".env") } })).toMatchObject({ block: true, reason: expect.stringMatching(/denied/) });
  });

  it("names the request tool only in the outside-roots block reason", () => {
    const root = mkdtempSync(join(tmpdir(), "seatbelt-guard-"));
    const outside = mkdtempSync(join(tmpdir(), "seatbelt-guard-outside-"));
    const policy = buildPolicy({ readable: [root], writable: [root], denyRead: [join(root, "secret")], denyWrite: [] }, root);
    const guard = captureGuard({ isActive: () => true, getPolicy: () => policy });

    const outsideReason = (guard({ toolName: "read", input: { path: join(outside, "x.txt") } }) as { reason: string }).reason;
    // The canonical path is kept and the hint names the tool the agent must call.
    expect(outsideReason).toContain(join(realpathSync(outside), "x.txt"));
    expect(outsideReason).toMatch(/outside allowed roots/);
    expect(outsideReason).toMatch(/seatbelt_request_access/);

    const deniedReason = (guard({ toolName: "read", input: { path: join(root, "secret", "x.txt") } }) as { reason: string }).reason;
    expect(deniedReason).toMatch(/denied by/);
    expect(deniedReason).not.toMatch(/seatbelt_request_access/);

    const invalidReason = (guard({ toolName: "read", input: {} }) as { reason: string }).reason;
    expect(invalidReason).toMatch(/missing or invalid path/);
    expect(invalidReason).not.toMatch(/seatbelt_request_access/);

    const unavailableReason = captureGuard({ isActive: () => true, getPolicy: () => undefined })({ toolName: "read", input: { path: "README.md" } }) as {
      reason: string;
    };
    expect(unavailableReason.reason).toMatch(/policy is unavailable/);
    expect(unavailableReason.reason).not.toMatch(/seatbelt_request_access/);
  });

  it("blocks guarded tools when active but policy is unavailable", () => {
    const guard = captureGuard({ isActive: () => true, getPolicy: () => undefined });
    expect(guard({ toolName: "read", input: { path: "README.md" } })).toMatchObject({
      block: true,
      reason: expect.stringMatching(/policy is unavailable/),
    });
  });
});
