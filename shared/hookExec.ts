import { resolveScopedRepo } from "./repoScope.js";
import { runRoute, type RouteRunResult } from "./routeRunner.js";

/**
 * `latch hook exec --stdin` — the client-agnostic hook surface.
 *
 * Clients differ, but almost all of them can pipe JSON into a command and look
 * at the exit code. So the judgement stays here, in one place, and adapters
 * (opencode today, anything else tomorrow) only forward an event.
 *
 * Default route is `change-discipline`, not `daily`: a repo without a task
 * would fail every tool call if the gate were `daily`. A caller that wants the
 * stricter contract passes `"route": "daily"`.
 */

export type HookEvent = {
  tool?: string;
  command?: string;
  repo?: string;
  window?: string;
  route?: string;
};

export type HookDecision = {
  allow: boolean;
  exitCode: number;
  route: string;
  status: string;
  linkId: string | null;
  next: string | null;
  log: string[];
};

export const DEFAULT_HOOK_ROUTE = "change-discipline";

function parseEvent(raw: string): HookEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`事件不是 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("事件必须是 JSON 对象");
  }
  const record = parsed as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof record[key] === "string" && String(record[key]).trim()
      ? String(record[key]).trim()
      : undefined;
  return {
    tool: text("tool"),
    command: text("command"),
    repo: text("repo"),
    window: text("window"),
    route: text("route"),
  };
}

/** The `下一步` line route runs print, if any. */
function nextFrom(log: string[]): string | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const line = log[i];
    if (line?.startsWith("下一步：")) return line.slice("下一步：".length).trim() || null;
  }
  return null;
}

function decisionOf(result: RouteRunResult): HookDecision {
  return {
    allow: result.exitCode === 0,
    exitCode: result.exitCode,
    route: result.route,
    status: result.status,
    linkId: result.linkId ?? null,
    next: nextFrom(result.log),
    log: result.log,
  };
}

export type HookOverrides = { route?: string; window?: string };

export async function runHookEvent(
  raw: string,
  overrides: HookOverrides = {},
): Promise<HookDecision> {
  let event: HookEvent;
  try {
    event = parseEvent(raw);
  } catch (e) {
    return {
      allow: false,
      exitCode: 2,
      route: overrides.route ?? DEFAULT_HOOK_ROUTE,
      status: "invalid-event",
      linkId: null,
      next: null,
      log: [e instanceof Error ? e.message : String(e)],
    };
  }

  const route = overrides.route ?? event.route ?? DEFAULT_HOOK_ROUTE;
  const window = overrides.window ?? event.window ?? "worktree";
  let repo: string;
  try {
    repo = await resolveScopedRepo(event.repo);
  } catch (e) {
    return {
      allow: false,
      exitCode: 2,
      route,
      status: "scope-error",
      linkId: null,
      next: null,
      log: [e instanceof Error ? e.message : String(e)],
    };
  }

  try {
    const result = await runRoute(route, repo, { window });
    return decisionOf(result);
  } catch (e) {
    return {
      allow: false,
      exitCode: 2,
      route,
      status: "route-error",
      linkId: null,
      next: null,
      log: [e instanceof Error ? e.message : String(e)],
    };
  }
}

/** Exit code for the shell: 0 allow, 2 deny. */
export function hookExitCode(decision: HookDecision): number {
  return decision.allow ? 0 : 2;
}
