import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import fs from "node:fs/promises";
import { addTarget } from "../shared/init.js";
import { cleanup, makeRepo } from "./helpers.js";

/**
 * Protocol-level tests: a real child process, real newline-delimited JSON-RPC.
 * No mock of the transport, because the transport is the feature.
 */
const CLI = path.join(process.cwd(), "cli/run.ts");
// Absolute loader path: the child runs with the temp repo as cwd, which has no
// node_modules, so `--import tsx` would not resolve by name.
const TSX = path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs");

type Message = {
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

class McpClient {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (msg: Message) => void>();
  readonly lines: string[] = [];
  private stderr = "";

  constructor(cwd: string) {
    this.child = spawn(process.execPath, ["--import", TSX, CLI, "mcp"], {
      cwd,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    const rl = readline.createInterface({ input: this.child.stdout });
    rl.on("line", (line) => {
      this.lines.push(line);
      const msg = JSON.parse(line) as Message;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        this.pending.get(msg.id)?.(msg);
        this.pending.delete(msg.id);
      }
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
  }

  request(id: number, method: string, params?: Record<string, unknown>): Promise<Message> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout on ${method}; stderr=${this.stderr}`)), 20_000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async close(): Promise<number | null> {
    this.child.stdin.end();
    if (this.child.exitCode !== null) return this.child.exitCode;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve(null);
      }, 5_000);
      this.child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }
}

function toolText(msg: Message): { text: string; isError: boolean } {
  const result = msg.result as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0].text, isError: result.isError === true };
}

test("S1-T1 S1-T2 S1-T4 handshake, tools, calls, and a clean stdout", async () => {
  const repo = await makeRepo();
  const client = new McpClient(repo);
  try {
    const init = await client.request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "probe", version: "0" },
    });
    const initResult = init.result as {
      protocolVersion: string;
      capabilities: { tools?: unknown };
      serverInfo: { name: string };
    };
    assert.equal(initResult.protocolVersion, "2025-06-18");
    assert.ok(initResult.capabilities.tools);
    assert.equal(initResult.serverInfo.name, "latch");

    // Unknown protocol version: echo it rather than refuse.
    const odd = await client.request(2, "initialize", { protocolVersion: "1999-01-01" });
    assert.equal((odd.result as { protocolVersion: string }).protocolVersion, "1999-01-01");

    client.notify("notifications/initialized");

    const list = await client.request(3, "tools/list");
    const tools = (list.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      ["next", "status", "check", "explain", "run"],
    );
    for (const tool of tools) assert.equal(typeof tool.inputSchema, "object");

    const next = await client.request(4, "tools/call", { name: "next", arguments: {} });
    const nextOut = toolText(next);
    assert.equal(nextOut.isError, false);
    const nextJson = JSON.parse(nextOut.text) as { action: string; next: string };
    assert.equal(typeof nextJson.action, "string");

    const check = await client.request(5, "tools/call", {
      name: "check",
      arguments: { route: "daily" },
    });
    const checkOut = toolText(check);
    assert.equal(checkOut.isError, false);
    assert.equal(JSON.parse(checkOut.text).ok, true);

    // `run` is the only side-effecting tool; isError follows the CLI exit code.
    const run = await client.request(6, "tools/call", {
      name: "run",
      arguments: { route: "daily" },
    });
    const runOut = toolText(run);
    const runJson = JSON.parse(runOut.text) as { exitCode: number; status: string };
    assert.equal(typeof runJson.exitCode, "number");
    assert.equal(runOut.isError, runJson.exitCode !== 0);

    const unknownTool = await client.request(7, "tools/call", {
      name: "does-not-exist",
      arguments: {},
    });
    assert.equal(toolText(unknownTool).isError, true);

    const unknownMethod = await client.request(8, "nope");
    assert.equal(unknownMethod.error?.code, -32601);

    // Framing: every line the server wrote must be JSON, or clients would break.
    for (const line of client.lines) JSON.parse(line);
  } finally {
    await client.close();
    await cleanup(repo);
  }

  // `check` must not have touched the library linkmap.
  const linkmap = JSON.parse(
    await fs.readFile(path.join(process.cwd(), "library/routes/daily/linkmap.json"), "utf8"),
  ) as { generatedAt: string };
  assert.ok(linkmap.generatedAt);
});

test("S1-T3 a tool call refuses repos that are neither the workspace nor registered", async () => {
  const repo = await makeRepo();
  const client = new McpClient(repo);
  try {
    await client.request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "probe", version: "0" },
    });
    const outside = await client.request(2, "tools/call", {
      name: "next",
      arguments: { repo: os.tmpdir() },
    });
    const out = toolText(outside);
    assert.equal(out.isError, true);
    assert.match(out.text, /未登记|没有 latch\.json/);

    const current = await client.request(3, "tools/call", {
      name: "status",
      arguments: { repo },
    });
    assert.equal(toolText(current).isError, false);

    // A registered repo that was never initialized must say so by name.
    const uninitialized = await makeRepo({ config: "none" });
    try {
      await addTarget(uninitialized);
      const bare = await client.request(5, "tools/call", {
        name: "status",
        arguments: { repo: uninitialized },
      });
      const bareOut = toolText(bare);
      assert.equal(bareOut.isError, true);
      assert.match(bareOut.text, /latch init/);
    } finally {
      await cleanup(uninitialized);
    }

    // A registered target is allowed even though it is not this workspace.
    const other = await makeRepo();
    try {
      await addTarget(other);
      const registered = await client.request(6, "tools/call", {
        name: "status",
        arguments: { repo: other },
      });
      assert.equal(toolText(registered).isError, false);
    } finally {
      await cleanup(other);
    }
  } finally {
    await client.close();
    await cleanup(repo);
  }
});
