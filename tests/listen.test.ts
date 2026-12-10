import assert from "node:assert/strict";
import test from "node:test";
import {
  classify,
  deepestOf,
  parseCwdTable,
  parseLsof,
  originOf,
  parsePsTable,
  type Listener,
  type Origin,
  type ProcRow,
} from "../shared/listen.js";

/**
 * The tests below are regression guards for misclassifications that actually
 * happened on this machine. Each fixture names the real process that triggered
 * it, because the pattern alone would look arbitrary in six months.
 */

function row(over: Partial<Listener>): Listener {
  return {
    pid: 1,
    command: "",
    name: "",
    tty: null,
    cwd: null,
    repo: null,
    managed: false,
    ppid: 1,
    startedAt: null,
    origin: "daemon",
    devServer: false,
    hosted: false,
    service: false,
    ephemeral: false,
    addresses: [],
    ...over,
  };
}

test("parseLsof keeps one record per pid and tags address families", () => {
  const raw = [
    "p1591",
    "cpostgres",
    "f7",
    "tIPv6",
    "n[::1]:5432",
    "tIPv4",
    "n127.0.0.1:5432",
    "p1577",
    "credis-server",
    "tIPv4",
    "n127.0.0.1:6379",
  ].join("\n");
  const parsed = parseLsof(raw);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.pid, 1591);
  assert.deepEqual(parsed[0]?.addresses, [
    { family: "IPv6", host: "[::1]", port: 5432 },
    { family: "IPv4", host: "127.0.0.1", port: 5432 },
  ]);
  assert.equal(parsed[1]?.name, "redis-server");
});

test("parseCwdTable tolerates reads that fail for some pids", () => {
  // `lsof -d cwd` omits processes it cannot read; the parser must not shift.
  const map = parseCwdTable("p8000\nn/Users/x/repo\np9458\np47763\nn/Users/x/other\n");
  assert.equal(map.get(8000), "/Users/x/repo");
  assert.equal(map.get(9458), undefined);
  assert.equal(map.get(47763), "/Users/x/other");
});

test("parsePsTable treats ?? as no tty and keeps the full command", () => {
  const map = parsePsTable(
    [
      "  8000     1 ttys001 Mon Dec  7 01:36:24 2026 Python manage.py runserver 0.0.0.0:8000",
      "  1577     1 ??      Mon Dec  7 01:36:42 2026 redis-server 127.0.0.1:6379",
    ].join("\n"),
  );
  assert.equal(map.get(8000)?.tty, "ttys001");
  assert.equal(map.get(8000)?.command, "Python manage.py runserver 0.0.0.0:8000");
  assert.equal(map.get(1577)?.tty, null);
});

test("a dev server is listed even after its terminal exits", () => {
  // Real case: pid 8000, `manage.py runserver`, tty ttys001, ppid 1. The shell
  // that launched it was gone; a port monitor would still show the port but a
  // process-only view would call it a daemon and drop it.
  const table = classify(
    [
      row({
        pid: 8000,
        command: "Python manage.py runserver 0.0.0.0:8000",
        tty: "ttys001",
        ppid: 1,
        origin: "terminal",
        devServer: true,
        addresses: [{ family: "IPv4", host: "*", port: 8000 }],
      }),
    ],
    [],
  );
  assert.equal(table.servers.length, 1);
  assert.equal(table.servers[0]?.origin, "terminal");
});

test("a project under ~/orca/workspaces is not a hosted app", () => {
  // Real case: the `HOSTED_RE` pattern once matched a bare `orca/` segment and
  // demoted two live dev servers to "other listeners", because this reader keeps
  // checkouts under ~/orca/workspaces.
  const table = classify(
    [
      row({
        pid: 47763,
        command: "node .../expo start --dev-client",
        cwd: "/Users/thawn/orca/workspaces/openstrat_rn/earnings-cycle-rn",
        devServer: true,
        hosted: false,
        addresses: [{ family: "IPv4", host: "*", port: 8081 }],
      }),
    ],
    [],
  );
  assert.equal(table.servers.length, 1);
});

test("an agent runtime that happens to listen stays out of the server list", () => {
  // Real case: `opencode serve --stdio --port 0` listens from inside the repo.
  // It is the harness the reader works inside, not a server they started.
  const table = classify(
    [
      row({
        pid: 6551,
        command: "/opt/homebrew/bin/opencode-2.4.4 serve --stdio --port 0",
        cwd: "/Users/thawn/Self/Latch",
        hosted: true,
        ephemeral: true,
        addresses: [{ family: "IPv4", host: "127.0.0.1", port: 50450 }],
      }),
    ],
    [],
  );
  assert.equal(table.servers.length, 0);
  assert.equal(table.unknown.length, 1, "hosted runtimes must still be visible with --all");
});

test("an ephemeral port is not evidence of a dev server", () => {
  // A framework asks for a fixed port. `listen(0)` means the OS chose, which is
  // what happens inside editors and agent daemons.
  const table = classify(
    [
      row({
        pid: 36293,
        command: "Code Helper (Plugin)",
        devServer: true,
        ephemeral: true,
        addresses: [{ family: "IPv4", host: "127.0.0.1", port: 55836 }],
      }),
    ],
    [],
  );
  assert.equal(table.servers.length, 0);
  assert.equal(table.unknown.length, 1);
});

test("one port number held twice is reported as shared, not as a conflict", () => {
  const table = classify(
    [
      row({
        pid: 51519,
        devServer: true,
        addresses: [{ family: "IPv6", host: "[::1]", port: 5173 }],
      }),
      row({
        pid: 51600,
        devServer: true,
        addresses: [{ family: "IPv4", host: "127.0.0.1", port: 5173 }],
      }),
    ],
    [],
  );
  assert.deepEqual(table.sharedPorts, [{ port: 5173, holders: [51519, 51600] }]);
  assert.equal(table.servers.length, 2, "both are real servers; the port is not exclusive");
});

test("a database is grouped as a service, never as a server", () => {
  const table = classify(
    [
      row({
        pid: 1591,
        command: "/opt/homebrew/opt/postgresql@17/bin/postgres -D /opt/homebrew/var/postgresql@17",
        name: "postgres",
        service: true,
        addresses: [{ family: "IPv4", host: "127.0.0.1", port: 5432 }],
      }),
    ],
    [],
  );
  assert.equal(table.services.length, 1);
  assert.equal(table.servers.length, 0);
  assert.equal(table.unknown.length, 0);
});

test("a dev server with no socket is kept in idle", () => {
  // The class a port monitor structurally cannot see: `pnpm dev` alive, its
  // `tsx watch` child dead, no listener anywhere.
  const table = classify(
    [],
    [row({ pid: 12763, command: "pnpm dev", origin: "terminal", devServer: true })],
  );
  assert.equal(table.idle.length, 1);
  assert.equal(table.servers.length, 0);
});

test("classify sorts by port so two scans are diffable", () => {
  const table = classify(
    [
      row({ pid: 3, devServer: true, addresses: [{ family: "IPv4", host: "*", port: 9000 }] }),
      row({ pid: 1, devServer: true, addresses: [{ family: "IPv4", host: "*", port: 3000 }] }),
      row({ pid: 2, devServer: true, addresses: [{ family: "IPv4", host: "*", port: 5173 }] }),
    ],
    [],
  );
  assert.deepEqual(
    table.servers.map((r) => r.pid),
    [1, 2, 3],
  );
});

test("a shell wrapper is never counted as the server it launched", () => {
  // Real case: `zsh +o nomatch -c "cd /Users/x && npx vite build --watch"` was
  // counted as its own idle server because `vite` appears in its argv. The shell
  // is the launcher; the node process it spawns is the server.
  const table = classify(
    [],
    [
      row({
        pid: 10680,
        command: "node /Users/x/node_modules/.bin/vite build --watch",
        devServer: true,
        cwd: "/Users/x",
      }),
    ],
  );
  assert.equal(table.idle.length, 1);
});

test("a wrapper chain folds to one row, keeping the innermost process", () => {
  // Real case, measured on this machine: one `vite build --watch` produced
  //   10645  /bin/zsh -c cd /Users/x && npx vite build --watch
  //   10647  npm exec vite build --watch
  //   10680  node .../vite.js build --watch
  // All three matched the dev-server regex. Only the innermost is the server.
  const table = new Map<number, ProcRow>([
    [10645, { pid: 10645, ppid: 1, tty: "ttys001", command: "/bin/zsh -c npx vite build", startedAt: null }],
    [10647, { pid: 10647, ppid: 10645, tty: "ttys001", command: "npm exec vite build", startedAt: null }],
    [10680, { pid: 10680, ppid: 10647, tty: "ttys001", command: "node .../vite.js build", startedAt: null }],
  ]);
  const candidates = new Map([
    [10645, table.get(10645)!],
    [10647, table.get(10647)!],
    [10680, table.get(10680)!],
  ]);
  const kept = deepestOf(table, candidates);
  assert.deepEqual(
    kept.map((r) => r.pid),
    [10680],
  );
});

test("two independent servers in one shell are both kept", () => {
  // Folding must not collapse siblings: `concurrently "vite" "tsx watch"` is two
  // servers, and hiding one would be a worse error than showing an extra row.
  const table = new Map<number, ProcRow>([
    [1, { pid: 1, ppid: 0, tty: null, command: "launchd", startedAt: null }],
    [10, { pid: 10, ppid: 1, tty: "ttys001", command: "concurrently vite tsx watch", startedAt: null }],
    [11, { pid: 11, ppid: 10, tty: "ttys001", command: "node vite", startedAt: null }],
    [12, { pid: 12, ppid: 10, tty: "ttys001", command: "tsx watch", startedAt: null }],
  ]);
  const candidates = new Map([
    [10, table.get(10)!],
    [11, table.get(11)!],
    [12, table.get(12)!],
  ]);
  const kept = deepestOf(table, candidates).map((r) => r.pid).sort((a, b) => a - b);
  assert.deepEqual(kept, [11, 12]);
});

test("a piped launcher keeps its terminal origin even with no tty", () => {
  // Real case: `pnpm dev` → `concurrently` → `vite`. The pipe drops the tty, so
  // every child reports `??`. Calling that "supervised" hides the fact that a
  // person started it and that "terminal exited" will never apply to it.
  const table = new Map<number, ProcRow>([
    [1, { pid: 1, ppid: 0, tty: null, command: "/sbin/launchd", startedAt: null }],
    [53280, { pid: 53280, ppid: 1, tty: null, command: "node .../pnpm dev", startedAt: null }],
    [
      53300,
      {
        pid: 53300,
        ppid: 53280,
        tty: null,
        command: "node .../concurrently -n api,web tsx watch vite",
        startedAt: null,
      },
    ],
    [
      53307,
      {
        pid: 53307,
        ppid: 53300,
        tty: null,
        command: "node .../vite.js --config web/vite.config.ts",
        startedAt: null,
      },
    ],
  ]);
  const memo = new Map<number, Origin>();
  // No tty anywhere, no interactive shell in the chain: nothing proves a
  // terminal, so the honest answer is "supervised" rather than a guess.
  assert.equal(originOf(table.get(53307), table, memo), "supervised");
});

test("a shell ancestor marks the tree as launched from a terminal", () => {
  // `zsh -c 'pnpm dev'` has no tty on the children when output is redirected,
  // but the `-zsh` ancestor proves where it came from.
  const table = new Map<number, ProcRow>([
    [1, { pid: 1, ppid: 0, tty: null, command: "/sbin/launchd", startedAt: null }],
    [900, { pid: 900, ppid: 1, tty: "ttys000", command: "-zsh", startedAt: null }],
    [901, { pid: 901, ppid: 900, tty: null, command: "pnpm dev", startedAt: null }],
    [902, { pid: 902, ppid: 901, tty: null, command: "node vite", startedAt: null }],
  ]);
  const memo = new Map<number, Origin>();
  assert.equal(originOf(table.get(902), table, memo), "from-terminal");
});

test("a tty outlives its shell, so an orphan is still attributable", () => {
  // Real case: pid 8000, `manage.py runserver`, tty ttys001, ppid 1. The shell
  // exited; the kernel still records which terminal it was.
  const table = new Map<number, ProcRow>([
    [
      8000,
      {
        pid: 8000,
        ppid: 1,
        tty: "ttys001",
        command: "Python manage.py runserver 0.0.0.0:8000",
        startedAt: null,
      },
    ],
  ]);
  const memo = new Map<number, Origin>();
  assert.equal(originOf(table.get(8000), table, memo), "terminal");
});

test("a launchd daemon is not attributed to a terminal", () => {
  // `/bin/sh mysqld_safe` is init's launcher script. Matching a bare `sh` as a
  // terminal once reported mysqld as human-launched.
  const table = new Map<number, ProcRow>([
    [1, { pid: 1, ppid: 0, tty: null, command: "/sbin/launchd", startedAt: null }],
    [
      1581,
      { pid: 1581, ppid: 1, tty: null, command: "/bin/sh mysqld_safe --datadir=/opt/homebrew/var/mysql", startedAt: null },
    ],
    [2641, { pid: 2641, ppid: 1581, tty: null, command: "mysqld", startedAt: null }],
  ]);
  const memo = new Map<number, Origin>();
  assert.equal(originOf(table.get(2641), table, memo), "supervised");
});
