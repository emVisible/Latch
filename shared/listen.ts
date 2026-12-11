import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gitRoot } from "./lease.js";

/**
 * Who is listening where, and whose directory is it.
 *
 * This module is deliberately read-only. It never kills a process, never binds
 * a port, and never writes a registry that could go stale. Three facts shape it:
 *
 * 1. A port number is not exclusive. Verified on macOS: one process can bind
 *    `::1:5173` while another binds `127.0.0.1:5173`, and neither can see the
 *    other. Any "this port is free" claim is therefore scoped to an address
 *    family, and any port registry written yesterday is a claim, not a fact.
 * 2. A dev server can be alive and hold no port at all. An orphaned `pnpm dev`
 *    whose `tsx watch` already died still consumes memory and lies about
 *    running. Port monitoring alone cannot see it, so we also report
 *    dev-server-shaped processes that own no socket.
 * 3. A listening process is not automatically a dev server. `opencode serve`,
 *    Pylance, Orca's terminal host and `redis-server` all listen; they are the
 *    runtime the reader works *inside*, not the thing they started. Two cheap
 *    facts separate them: whether argv names a server at all, and whether the
 *    process has a controlling tty. Both come from the kernel; guessing from
 *    the parent chain produced wrong answers in both directions here.
 *
 * Everything below is derived from the machine at read time. Nothing is cached.
 */

export type Address = {
  family: "IPv4" | "IPv6" | "unknown";
  /** `*` when the process listens on every interface. */
  host: string;
  port: number;
};

/** Who owns the top of this process's tree. */
export type Origin =
  /** Attached to a terminal right now: a human or agent launched it and is there. */
  | "terminal"
  /** Launched from a terminal, but detached from it (a supervisor dropped the tty). */
  | "from-terminal"
  /** No terminal anywhere in the chain, parent is 1: launched as a daemon. */
  | "daemon"
  /** No terminal in the chain, parent is not 1: some other process owns it. */
  | "supervised"
  /** The process exited between the socket scan and the process scan. */
  | "gone";

export type Listener = {
  pid: number;
  command: string;
  /** Short program name as lsof reports it. */
  name: string;
  /** Controlling terminal (`ttys001`), or `??` when there is none. */
  tty: string | null;
  /** Working directory, read from the kernel. */
  cwd: string | null;
  /** Repo root of `cwd` when it is inside a git repository. */
  repo: string | null;
  /** `.latch/` or `latch.policy.json` at `repo`: a Latch target. */
  managed: boolean;
  /** Parent pid. `1` means it was reparented to launchd. */
  ppid: number | null;
  /** Wall clock start time as seen on the process table. */
  startedAt: string | null;
  /** See `Origin`. */
  origin: Origin;
  /** argv matched a dev-server signature. */
  devServer: boolean;
  /** argv matched a hosted runtime (app bundle, editor extension, agent daemon). */
  hosted: boolean;
  /** argv matched a long-running service (database, adb, mDNS). */
  service: boolean;
  /** Every bound address is in the OS ephemeral range. */
  ephemeral: boolean;
  /** Every socket the process is listening on. */
  addresses: Address[];
};

export type ListenTable = {
  scannedAt: string;
  /** Dev servers a human plausibly started. What the reader came for. */
  servers: Listener[];
  /** Dev-server-shaped, holds no socket, still alive. Port monitors cannot see these. */
  idle: Listener[];
  /** Everything else that listens, including hosted runtimes. */
  unknown: Listener[];
  /** Databases, adb, mDNS: shown but never touched. */
  services: Listener[];
  /** One port number held by several processes: different address families. */
  sharedPorts: { port: number; holders: number[] }[];
  error: string | null;
};

/**
 * Dev-server signatures. Narrow on purpose: a wrong positive tells the reader
 * to clean up something they need.
 */
const DEV_SERVER_RE =
  /(\bvite\b|\bnext(\s+-p|\s+dev|$)|next-server|\bnuxt\b|\bastro\b|\bnodemon\b|\bwebpack\b|\bturbo(?:pack)?\b|\btsx\s+watch\b|\bconcurrently\b|\bwrangler\b|\bremix\b|\bsvelte-kit\b|runserver|\bmanage\.py\b|\bexpo(\s+start|\s+run|$)|expo-agent-cli|\bflask\s+run\b|\buvicorn\b|\bgunicorn\b|\bhypercorn\b|\buv\s+run\b|\bpoetry\s+run\b|bin\.run_server|serve-sim)/i;

/**
 * Hosted by an application, not by the reader's project. Matched against both
 * argv and the executable path; these must never appear as dev servers even
 * when their cwd happens to be a project.
 *
 * Must not match on a bare `orca/` segment: `~/orca/workspaces/<repo>` is where
 * this reader keeps their own checkouts, and treating that path as an app bundle
 * demoted two live dev servers to "other listeners" when it was first written.
 */
const HOSTED_RE =
  /(\/Applications\/|\/Library\/Application Support\/|\.vscode\/extensions\/|\.cursor\/extensions\/|\.orca\/|Library\/Application Support\/orca|opencode-\d|Code Helper|Pylance|ms-python|terminal-host)/i;

/** Services we show but never invite the reader to touch. */
const SERVICE_RE =
  /(postgres|postmaster|mysqld|redis-server|mongod|dockerd|rapportd|ControlCenter|\badb\b|sshd|mDNSResponder)/i;

/**
 * A shell running a command string. Its argv is the whole script, so any word in
 * it — including a path that happens to contain `vite` — would be read as a
 * server signature. A shell is never the server; the process it spawns is.
 */
const SHELL_WRAPPER_RE =
  /^\/?[^\s/]*\/(?:-?zsh|-?bash|-?fish|-?sh|dash)\b|^-?(?:zsh|bash|fish|sh|dash)\s/;

/** A port we did not ask for: the OS handed it out (`listen(0)`). */
function isEphemeral(port: number): boolean {
  return port >= 49152 && port <= 65535;
}

function run(cmd: string, args: string[]): { stdout: string; ok: boolean } {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 16_000_000 });
  return { stdout: r.stdout ?? "", ok: r.status === 0 };
}

/** Parse `lsof -F` output: one field per line, `p`/`c` start a record. */
export function parseLsof(raw: string): {
  pid: number;
  name: string;
  addresses: Address[];
}[] {
  const out: { pid: number; name: string; addresses: Address[] }[] = [];
  let cur: { pid: number; name: string; addresses: Address[] } | null = null;
  let family: Address["family"] = "unknown";
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      if (cur) out.push(cur);
      cur = { pid: Number(value), name: "", addresses: [] };
      continue;
    }
    if (!cur) continue;
    if (tag === "c") {
      cur.name = value;
      continue;
    }
    if (tag === "t") {
      family = value.startsWith("IPv6") ? "IPv6" : value.startsWith("IPv4") ? "IPv4" : "unknown";
      continue;
    }
    if (tag === "n") {
      const m = value.match(/^(.*):(\d+)$/);
      if (!m) continue;
      cur.addresses.push({ family, host: m[1] || "*", port: Number(m[2]) });
      family = "unknown";
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Parse `lsof -Fpn -d cwd`: `p<pid>` then `n<cwd>`. */
export function parseCwdTable(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid: number | null = null;
  for (const line of raw.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null) out.set(pid, line.slice(1));
  }
  return out;
}

export type ProcRow = {
  pid: number;
  ppid: number;
  tty: string | null;
  command: string;
  startedAt: string | null;
};

/**
 * One `ps` for the whole process table. All fields come back in a single call so
 * enrichment costs one read instead of four per pid — measured 1.15s for 18
 * listeners before this, ~120ms after.
 *
 * `tty` is included because it is a fact the kernel states, not an inference:
 * `??` means no controlling terminal. Deciding "was this launched by a shell"
 * by walking parent chains produced two wrong answers on this machine —
 * `/bin/sh mysqld_safe` read as a terminal, and a listener whose shell had exited
 * read as a daemon.
 */
export function parsePsTable(raw: string): Map<number, ProcRow> {
  const out = new Map<number, ProcRow>();
  for (const line of raw.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.{24})\s+(.*)$/);
    if (!m) continue;
    const tty = m[3] === "??" || m[3] === "?" ? null : m[3];
    out.set(Number(m[1]), {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      tty,
      startedAt: m[4].trim() || null,
      command: m[5],
    });
  }
  return out;
}

function processTable(): Map<number, ProcRow> {
  const { stdout, ok } = run("ps", ["-ax", "-o", "pid=,ppid=,tty=,lstart=,command="]);
  return ok ? parsePsTable(stdout) : new Map();
}

/** Everything on the machine, plus its cwd where readable. One lsof, one ps. */
function machineView(): { table: Map<number, ProcRow>; cwds: Map<number, string> } {
  const table = processTable();
  const { stdout, ok } = run("lsof", ["-a", "-d", "cwd", "-Fpn"]);
  return { table, cwds: ok ? parseCwdTable(stdout) : new Map() };
}

/**
 * A terminal, or an interactive shell. Proof that a person or an agent launched
 * the tree.
 *
 * Deliberately excludes a plain `sh`: `/bin/sh mysqld_safe` is init's launcher
 * script, not someone at a keyboard. An interactive shell is `-zsh`/`-bash`/`-fish`;
 * a script runner is not.
 */
const TERMINAL_ANCESTOR_RE =
  /(^|[\s/])(-[a-z]*(?:zsh|bash|fish)|\/dev\/ttys|login\b|tmux\b|screen\b|Warp\b|iTerm2?\b|Ghostty\b|kitty\b|Alacritty\b|WezTerm\b|terminal-host)/i;

/**
 * Origin from what the kernel states: the controlling tty (a fact) and the
 * ancestors above it (an inference, used only when there is no tty).
 *
 * Both are needed. `pnpm dev` run through `concurrently` has **no** tty — the
 * pipe detaches it — yet a person did launch it; reporting it as "supervised"
 * hides the one thing the reader cares about. Conversely a tty survives its
 * shell's exit, which is how an orphaned dev server stays visible.
 */
export function originOf(
  row: ProcRow | undefined,
  table: Map<number, ProcRow>,
  memo: Map<number, Origin>,
): Origin {
  if (!row) return "gone";
  if (row.tty) return "terminal";

  const cached = memo.get(row.pid);
  if (cached) return cached;

  let verdict: Origin = row.ppid <= 1 ? "daemon" : "supervised";
  const seen = new Set<number>();
  let cur: number | null = row.ppid;
  while (cur !== null && cur > 1 && !seen.has(cur)) {
    seen.add(cur);
    const ancestor = table.get(cur);
    if (!ancestor) break;
    if (TERMINAL_ANCESTOR_RE.test(ancestor.command)) {
      verdict = "from-terminal";
      break;
    }
    // A tty on any ancestor also proves a terminal is behind this process.
    if (ancestor.tty) {
      verdict = "from-terminal";
      break;
    }
    cur = ancestor.ppid;
  }
  memo.set(row.pid, verdict);
  return verdict;
}

/**
 * Repo root for a cwd, memoized per scan.
 *
 * `git -C` is one fork per call, and a machine with 21 listeners had 18 of them
 * sharing six cwds. Caching by cwd also avoids re-resolving the same repo for a
 * process family.
 */
function repoResolver(): (cwd: string | null) => string | null {
  const memo = new Map<string, string | null>();
  return (cwd) => {
    if (!cwd) return null;
    const cached = memo.get(cwd);
    if (cached !== undefined) return cached;
    let root: string | null = null;
    try {
      root = gitRoot(cwd);
    } catch {
      root = null;
    }
    memo.set(cwd, root);
    return root;
  };
}

/**
 * Synchronous on purpose: one `stat` per repo, and this runs inside the scan
 * rather than the request path.
 */
function managedRepo(root: string | null): boolean {
  if (!root) return false;
  if (fs.existsSync(path.join(root, "latch.json"))) return true;
  if (fs.existsSync(path.join(root, "latch.policy.json"))) return true;
  try {
    return fs.statSync(path.join(root, ".latch")).isDirectory();
  } catch {
    return false;
  }
}

function enrich(
  pid: number,
  name: string,
  addresses: Address[],
  table: Map<number, ProcRow>,
  cwds: Map<number, string>,
  repoFor: (cwd: string | null) => string | null,
  originMemo: Map<number, Origin>,
): Listener {
  const row = table.get(pid);
  const command = row?.command ?? name ?? "";
  const cwd = cwds.get(pid) ?? null;
  const repo = repoFor(cwd);
  return {
    pid,
    command,
    name: name || command.split(" ")[0] || "",
    cwd,
    repo,
    managed: managedRepo(repo),
    ppid: row?.ppid ?? null,
    startedAt: row?.startedAt ?? null,
    tty: row?.tty ?? null,
    origin: originOf(row, table, originMemo),
    devServer: DEV_SERVER_RE.test(command) || DEV_SERVER_RE.test(name),
    hosted: HOSTED_RE.test(command) || HOSTED_RE.test(name),
    service: SERVICE_RE.test(command) || SERVICE_RE.test(name),
    ephemeral: addresses.length > 0 && addresses.every((a) => isEphemeral(a.port)),
    addresses,
  };
}

/**
 * One pass over the machine: sockets, process table, cwds. `lsof -i` needs no
 * privileges on macOS and takes ~20ms; `ps -ax` is one fork. Both are shared by
 * the listening scan and the idle scan so a single table costs one read each.
 */
function scan(): {
  rows: Listener[];
  idle: Listener[];
  error: string | null;
} {
  const { stdout, ok } = run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcnt"]);
  if (!ok && !stdout) {
    return { rows: [], idle: [], error: "lsof 执行失败：无法读取监听端口" };
  }
  const { table, cwds } = machineView();
  const repoFor = repoResolver();
  const originMemo = new Map<number, Origin>();
  const rows = parseLsof(stdout).map((item) =>
    enrich(item.pid, item.name, item.addresses, table, cwds, repoFor, originMemo),
  );
  const idle = idleFrom(table, cwds, repoFor, new Set(rows.map((r) => r.pid)), originMemo);
  return { rows, idle, error: null };
}

/**
 * Dev-server-shaped processes that own no listening socket. This is the class a
 * port monitor structurally cannot see, and the one that cost this machine a
 * stale `pnpm dev` for hours.
 *
 * Wrappers are folded. A shell chain such as
 * `zsh -c …` → `npm exec vite` → `node vite.js build --watch` is one server with
 * two parents, not three servers. Counting all of them would teach the reader to
 * kill the same thing three times.
 */
function idleFrom(
  table: Map<number, ProcRow>,
  cwds: Map<number, string>,
  repoFor: (cwd: string | null) => string | null,
  exclude: Set<number>,
  originMemo: Map<number, Origin>,
): Listener[] {
  if (table.size === 0) return [];
  // Anything that is an ancestor of something already listening is the same
  // server wearing a wrapper.
  const ancestors = new Set<number>();
  for (const pid of exclude) {
    let cur = table.get(pid)?.ppid ?? null;
    while (cur && cur > 1 && !ancestors.has(cur)) {
      ancestors.add(cur);
      cur = table.get(cur)?.ppid ?? null;
    }
  }

  const candidates = new Map<number, ProcRow>();
  for (const [pid, row] of table) {
    if (exclude.has(pid) || ancestors.has(pid)) continue;
    if (SHELL_WRAPPER_RE.test(row.command)) continue;
    if (!DEV_SERVER_RE.test(row.command)) continue;
    if (SERVICE_RE.test(row.command)) continue;
    if (HOSTED_RE.test(row.command)) continue;
    candidates.set(pid, row);
  }

  return deepestOf(table, candidates).map((row) =>
    enrich(row.pid, row.command.split(" ")[0] ?? "", [], table, cwds, repoFor, originMemo),
  );
}

/**
 * Keep only the deepest member of each candidate family.
 *
 * `zsh -c …` → `npm exec vite` → `node vite.js` are three process-table rows for
 * one server. Keeping the innermost one names the thing the reader actually has
 * to think about, and stops the table from inviting a three-step cleanup for a
 * single server. Pure, so it can be tested without a live machine.
 */
export function deepestOf(
  table: Map<number, ProcRow>,
  candidates: Map<number, ProcRow>,
): ProcRow[] {
  const wrappers = new Set<number>();
  for (const pid of candidates.keys()) {
    let cur = table.get(pid)?.ppid ?? null;
    while (cur && cur > 1) {
      if (candidates.has(cur)) wrappers.add(cur);
      cur = table.get(cur)?.ppid ?? null;
    }
  }
  return [...candidates.values()].filter((row) => !wrappers.has(row.pid));
}

/** Listening sockets only. Kept for callers that need nothing else. */
export function listenersNow(): { rows: Listener[]; error: string | null } {
  const { rows, error } = scan();
  return { rows, error };
}

/**
 * Group a raw listener table into the four views, with no I/O.
 *
 * This is the decision the whole module exists to make, so it is a pure
 * function of the rows: given a fixed machine it always answers the same way,
 * and it can be tested with fixtures instead of against whatever happens to be
 * running.
 *
 * The order mirrors the reader's questions:
 *
 * 1. `servers` — argv names a dev server, an app did not launch it, and it took
 *    a port a framework asked for. This is what they came for.
 * 2. `unknown` — everything else that listens. Hosted runtimes stay here rather
 *    than being dropped: "Orca holds 3100" is a real fact about the machine, and
 *    hiding it would make the table lie by omission.
 *
 * Tty status never decides membership, only annotation. A server whose terminal
 * has exited is still the server the reader must be told about.
 */
export function classify(rows: Listener[], idle: Listener[]): ListenTable {
  const services = rows.filter((row) => row.service);
  const rest = rows.filter((row) => !row.service);
  const serverLike = (row: Listener): boolean => row.devServer && !row.hosted && !row.ephemeral;

  const servers = rest.filter(serverLike).sort(byFirstPort);
  const unknown = rest.filter((row) => !servers.includes(row)).sort(byFirstPort);

  // Same port number twice = different address families. Worth naming, because
  // it is the reason a "port is free" check can be wrong: verified on macOS,
  // `::1:5173` and `127.0.0.1:5173` can belong to two different processes.
  const byPort = new Map<number, Set<number>>();
  for (const row of rows) {
    for (const address of row.addresses) {
      const set = byPort.get(address.port) ?? new Set<number>();
      set.add(row.pid);
      byPort.set(address.port, set);
    }
  }
  const sharedPorts = [...byPort.entries()]
    .filter(([, pids]) => pids.size > 1)
    .map(([port, pids]) => ({ port, holders: [...pids].sort((a, b) => a - b) }))
    .sort((a, b) => a.port - b.port);

  return {
    scannedAt: new Date().toISOString(),
    servers,
    unknown,
    idle: idle.sort((a, b) => a.pid - b.pid),
    services: services.sort(byFirstPort),
    sharedPorts,
    error: null,
  };
}

export async function listenTable(): Promise<ListenTable> {
  const { rows, idle, error } = scan();
  return { ...classify(rows, idle), scannedAt: new Date().toISOString(), error };
}

function byFirstPort(a: Listener, b: Listener): number {
  return (a.addresses[0]?.port ?? 0) - (b.addresses[0]?.port ?? 0);
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
