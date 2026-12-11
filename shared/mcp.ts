import fsSync from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { botNext } from "./bot.js";
import { readConfig } from "./config.js";
import { installedProviders, type HookProvider } from "./hooks.js";
import { gitRoot } from "./lease.js";
import { loopView } from "./loopView.js";
import { LATCH_ROOT } from "./paths.js";
import { policyOfConfig } from "./schema.js";
import { loadSettings } from "./settings.js";
import { readConfigState } from "./config.js";
import {
  checkRoute,
  explainRouteReport,
  runRoute,
} from "./routeRunner.js";

/**
 * A minimal MCP server over stdio.
 *
 * Five tools, four methods, newline-delimited JSON-RPC 2.0. No dependencies:
 * the official SDK unpacks to 4.5 MB with 16 packages (express, cors, hono,
 * jose) while this whole tool ships at 389 kB. If a client ever rejects this
 * implementation, swapping in the SDK does not touch the tool layer.
 *
 * Hard rule: stdout carries protocol lines only. Everything else — errors,
 * diagnostics, stack traces — goes to stderr, because one stray line breaks
 * framing for the client.
 */

type JsonRpcId = string | number | null;

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const TOOLS: ToolDefinition[] = [
  {
    name: "next",
    description:
      "只给一个下一步。返回 action/exitCode/next/reason，等价于 latch next。",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string", description: "仓库路径；默认当前工作区" } },
      additionalProperties: false,
    },
  },
  {
    name: "status",
    description: "只读：清单、纪律、hook 声明与实装、下一步。等价于 latch status。",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "check",
    description: "编译体检一条路由。只读：不写 linkmap（CLI 的 check 会写）。",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string" },
        repo: { type: "string" },
      },
      required: ["route"],
      additionalProperties: false,
    },
  },
  {
    name: "explain",
    description: "打印原子真值与各阶段命中的 link。等价于 latch explain <route>。",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string" },
        repo: { type: "string" },
        window: { type: "string" },
      },
      required: ["route"],
      additionalProperties: false,
    },
  },
  {
    name: "run",
    description:
      "真实跑一条路由。会写回执并取租约；人工正在跑同一条路由时返回 isError。等价于 latch route <route>。",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string" },
        repo: { type: "string" },
        window: { type: "string" },
      },
      required: ["route"],
      additionalProperties: false,
    },
  },
];

class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

function samePath(a: string, b: string): boolean {
  // Compare real paths: /tmp is /private/tmp on macOS, and a raw string compare
  // would call the caller's own workspace "unregistered".
  try {
    return fsSync.realpathSync(a) === fsSync.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

/**
 * Which repo a tool call means.
 *
 * Explicit `repo` must be the caller's workspace or a registered target; a
 * missing `repo` means the workspace the agent started in. Anything else is
 * refused by name, so a stray path cannot make Latch read an unrelated tree.
 */
async function resolveToolRepo(input: unknown): Promise<string> {
  const requested = typeof input === "string" && input.trim() ? input.trim() : null;
  const start = requested ? path.resolve(requested) : process.cwd();
  const root = gitRoot(start);
  const settings = await loadSettings();
  const registered = settings.targets.map((t) => path.resolve(t.path));
  const current = typeof settings.current === "string" ? path.resolve(settings.current) : null;
  const workspace = gitRoot(process.cwd());
  const allowed =
    registered.some((p) => samePath(p, root)) ||
    (current !== null && samePath(current, root)) ||
    samePath(workspace, root);
  if (!allowed) {
    throw new ToolError(
      `仓库未登记：${root}。先在这个目录运行 latch init，或改传当前工作区。`,
    );
  }
  const state = await readConfigState(root);
  if (state.state === "legacy") {
    throw new ToolError(`这个仓库还是旧格式（latch.policy.json）：运行 latch migrate --write`);
  }
  if (state.state === "missing") {
    throw new ToolError(`没有 latch.json：在该仓库运行 latch init`);
  }
  return root;
}

function argString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  switch (name) {
    case "next": {
      const repo = await resolveToolRepo(argString(args, "repo"));
      const result = await botNext(repo);
      return { text: JSON.stringify(result, null, 2), isError: false };
    }
    case "status": {
      const repo = await resolveToolRepo(argString(args, "repo"));
      const config = await readConfig(repo);
      const policy = policyOfConfig(config);
      const declared = (["claude", "cursor", "git"] as HookProvider[]).filter(
        (p) => config.hooks?.[p] === true,
      );
      const installed = await installedProviders(repo);
      const view = await loopView(repo);
      return {
        text: JSON.stringify(
          {
            repo,
            discipline: policy.changeDiscipline,
            hooks: { declared, installed },
            next: view.next,
            nextKind: view.nextKind,
          },
          null,
          2,
        ),
        isError: false,
      };
    }
    case "check": {
      const route = argString(args, "route");
      if (!route) throw new ToolError("check 需要 route");
      await resolveToolRepo(argString(args, "repo"));
      const result = await checkRoute(route, { write: false });
      return {
        text: JSON.stringify(
          { ok: result.report.ok, linkmapWritten: result.linkmapWritten, report: result.report },
          null,
          2,
        ),
        isError: !result.report.ok,
      };
    }
    case "explain": {
      const route = argString(args, "route");
      if (!route) throw new ToolError("explain 需要 route");
      const repo = await resolveToolRepo(argString(args, "repo"));
      const report = await explainRouteReport(route, repo, argString(args, "window") ?? "worktree");
      return { text: JSON.stringify(report, null, 2), isError: false };
    }
    case "run": {
      const route = argString(args, "route");
      if (!route) throw new ToolError("run 需要 route");
      const repo = await resolveToolRepo(argString(args, "repo"));
      const result = await runRoute(route, repo, {
        window: argString(args, "window") ?? "worktree",
      });
      return {
        text: JSON.stringify(
          {
            exitCode: result.exitCode,
            status: result.status,
            linkId: result.linkId,
            pendingSlot: result.pendingSlot,
            log: result.log,
          },
          null,
          2,
        ),
        isError: result.exitCode !== 0,
      };
    }
    default:
      throw new ToolError(`未知工具：${name}`);
  }
}

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

function serverVersion(): string {
  try {
    const raw = JSON.parse(
      fsSync.readFileSync(path.join(LATCH_ROOT, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof raw.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** One request in, at most one response out. Notifications produce none. */
async function handle(
  request: JsonRpcRequest,
): Promise<Record<string, unknown> | null> {
  const id = request.id ?? null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });

  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return fail(-32600, "Invalid Request");
  }

  switch (request.method) {
    case "initialize": {
      const requested = request.params?.protocolVersion;
      return reply({
        // Echo the client's version: the four methods we implement are stable
        // across revisions, and refusing an unknown one only hurts adoption.
        protocolVersion: typeof requested === "string" ? requested : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "latch", version: serverVersion() },
      });
    }
    case "notifications/initialized":
      return null;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = request.params?.name;
      const args = request.params?.arguments;
      if (typeof name !== "string") return fail(-32602, "tools/call 需要 name");
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      try {
        const outcome = await callTool(name, record);
        return reply({
          content: [{ type: "text", text: outcome.text }],
          isError: outcome.isError,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${request.method}`);
  }
}

/**
 * Serve until stdin closes. Returns the number of protocol errors seen, which
 * the CLI turns into an exit code only when every request failed.
 */
export async function runMcpServer(): Promise<number> {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let failures = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(line) as JsonRpcRequest;
    } catch {
      failures++;
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      continue;
    }
    const response = await handle(request);
    if (!response) continue;
    if ("error" in response) failures++;
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
  return failures > 0 ? 1 : 0;
}
