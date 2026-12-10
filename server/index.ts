import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { listDomains, readDomain } from "../shared/domain.js";
import { assertSafeName, LATCH_ROOT } from "../shared/paths.js";
import { listSkills, readSkill } from "../shared/skill.js";
import { loadSettings } from "../shared/settings.js";
import { gitRoot } from "../shared/lease.js";
import { buildBranchView, timelineFacts } from "../shared/branchView.js";
import {
  addDecision,
  chooseOption,
  DecisionError,
  readDecisionFile,
} from "../shared/decisions.js";
import { counterfactuals, projectRoute } from "../shared/projection.js";
import { readTimeline, verifyTimeline } from "../shared/timeline.js";
import { validateDecisionOptions } from "../shared/schema.js";
import { loadAtomRegistry, evaluateAtoms } from "../shared/atoms.js";
import { readRoute } from "../shared/route.js";
import { collectSnapshot } from "../shared/snapshot.js";
import fs from "node:fs/promises";
import path from "node:path";

const app = new Hono();

app.use(
  "*",
  cors({
    origin: ["http://localhost:5173", "http://127.0.0.1:5173"],
  }),
);

function safe(name: string): string | null {
  try {
    return assertSafeName(name);
  } catch {
    return null;
  }
}

/**
 * The web may read any repo Latch is registered to operate on. It may not read
 * an arbitrary path: `settings.json` is the allowlist, and it is written by
 * `latch init` / `latch target add`, not by a browser form.
 */
async function resolveRepo(raw: string): Promise<string | null> {
  if (!raw || !path.isAbsolute(raw)) return null;
  const settings = await loadSettings();
  const known = [
    ...settings.targets.map((t) => t.path),
    ...(settings.current ? [settings.current] : []),
  ].map((p) => path.resolve(p));
  const requested = path.resolve(raw);
  if (!known.includes(requested)) return null;
  try {
    const real = await fs.realpath(requested);
    return real;
  } catch {
    return null;
  }
}

async function repoParam(value: string | undefined): Promise<string | null> {
  const settings = await loadSettings();
  const raw = value || settings.current || "";
  return resolveRepo(raw);
}

app.get("/api/health", (c) => c.json({ ok: true, root: LATCH_ROOT }));

app.get("/api/skills", async (c) => {
  const names = await listSkills();
  const items = await Promise.all(
    names.map(async (name) => {
      const skill = await readSkill(name);
      return { name, description: skill.description, issues: skill.issues };
    }),
  );
  return c.json({ skills: items });
});

app.get("/api/skills/:name", async (c) => {
  const name = safe(c.req.param("name"));
  if (!name) return c.json({ error: "invalid name" }, 400);
  try {
    return c.json(await readSkill(name));
  } catch {
    return c.json({ error: "not found" }, 404);
  }
});

app.get("/api/domains", async (c) => {
  const names = await listDomains();
  const items = await Promise.all(
    names.map(async (name) => {
      const def = await readDomain(name);
      return { name, description: def.description };
    }),
  );
  return c.json({ domains: items });
});

app.get("/api/domains/:name", async (c) => {
  const name = safe(c.req.param("name"));
  if (!name) return c.json({ error: "invalid name" }, 400);
  try {
    return c.json(await readDomain(name));
  } catch {
    return c.json({ error: "not found" }, 404);
  }
});

app.get("/api/repos", async (c) => {
  const settings = await loadSettings();
  return c.json({
    current: settings.current ?? null,
    targets: settings.targets.map((t) => ({ id: t.id, label: t.label, path: t.path })),
  });
});

app.get("/api/timeline", async (c) => {
  const repo = await repoParam(c.req.query("repo"));
  if (!repo) return c.json({ error: "仓库未登记；先用 latch init 或 latch target add" }, 403);
  const project = c.req.query("project") !== "0";
  const view = await buildBranchView(repo, { project });
  const facts = await timelineFacts(repo);
  return c.json({ repo, view, facts });
});

app.get("/api/timeline/verify", async (c) => {
  const repo = await repoParam(c.req.query("repo"));
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  const timeline = await readTimeline(repo);
  return c.json({
    ok: timeline.broken.length === 0 && verifyTimeline(timeline.nodes).length === 0,
    broken: timeline.broken,
  });
});

app.get("/api/timeline/nodes", async (c) => {
  const repo = await repoParam(c.req.query("repo"));
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  const timeline = await readTimeline(repo);
  return c.json(timeline);
});

/**
 * Recording a decision is the only write the web offers. Adopting an option is
 * a second, explicit write; both append. Nothing here edits a run or a verdict.
 */
app.post("/api/timeline/decision", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    repo?: string;
    title?: string;
    question?: string;
    route?: string;
    rationale?: string;
    options?: unknown;
  } | null;
  if (!body) return c.json({ error: "需要 JSON 请求体" }, 400);
  const repo = await repoParam(body.repo);
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  const issues = validateDecisionOptions(body.options);
  if (issues.length) return c.json({ error: issues.join("；") }, 400);
  try {
    const node = await addDecision(repo, {
      title: String(body.title ?? ""),
      question: String(body.question ?? ""),
      route: String(body.route ?? "daily"),
      ...(body.rationale ? { rationale: String(body.rationale) } : {}),
      options: body.options as never,
    });
    return c.json({ node });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

app.post("/api/timeline/choose", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    repo?: string;
    decision?: string;
    option?: string;
    rationale?: string;
  } | null;
  if (!body?.decision || !body.option) {
    return c.json({ error: "需要 decision 与 option" }, 400);
  }
  const repo = await repoParam(body.repo);
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  try {
    const node = await chooseOption(repo, {
      decision: body.decision,
      option: body.option,
      ...(body.rationale ? { rationale: body.rationale } : {}),
    });
    return c.json({ node });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return c.json({ error: message }, e instanceof DecisionError ? 409 : 400);
  }
});

app.delete("/api/timeline/choose", async (c) => {
  return c.json({ error: "时间线是追加式：不能撤销一次采纳，请记录 reconsile 或新决定" }, 405);
});

app.post("/api/timeline/import", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    repo?: string;
    file?: string;
  } | null;
  if (!body?.file) return c.json({ error: "需要 file" }, 400);
  const repo = await repoParam(body.repo);
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  try {
    const doc = await readDecisionFile(body.file);
    const node = await addDecision(repo, {
      title: doc.title,
      question: doc.question,
      route: doc.route,
      ...(doc.rationale ? { rationale: doc.rationale } : {}),
      options: doc.options.map((o) => ({
        id: o.id,
        label: o.label,
        assumption: o.assumption ?? {},
      })),
    });
    return c.json({ node });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

async function currentValues(repo: string, routeName: string): Promise<Record<string, boolean>> {
  const route = await readRoute(routeName);
  const registry = await loadAtomRegistry();
  const snapshot = await collectSnapshot(repo, "worktree");
  return evaluateAtoms(route.routingAtoms, snapshot, registry.atoms).values;
}

app.get("/api/projection/:route", async (c) => {
  const routeName = safe(c.req.param("route"));
  if (!routeName) return c.json({ error: "invalid route" }, 400);
  const repo = await repoParam(c.req.query("repo"));
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  const pins: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(c.req.queries())) {
    if (!key.startsWith("pin.")) continue;
    pins[key.slice(4)] = value[0] === "true";
  }
  try {
    const result = await projectRoute(routeName, {
      atoms: { ...(await currentValues(repo, routeName)), ...pins },
      slots: {},
    });
    return c.json(result);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

app.get("/api/what-if/:route", async (c) => {
  const routeName = safe(c.req.param("route"));
  if (!routeName) return c.json({ error: "invalid route" }, 400);
  const repo = await repoParam(c.req.query("repo"));
  if (!repo) return c.json({ error: "仓库未登记" }, 403);
  try {
    const report = await counterfactuals(routeName, {
      atoms: await currentValues(repo, routeName),
      slots: {},
      k: c.req.query("k") === "2" ? 2 : 1,
    });
    return c.json(report);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`Latch API http://127.0.0.1:${port}`);
});
