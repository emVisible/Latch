import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureLatchGitignore } from "./journal.js";
import { repoLatch } from "./paths.js";
import { validateDecision, validateDecisionOptions } from "./schema.js";
import {
  appendTimeline,
  readTimeline,
  writeHead,
  type ChooseNode,
  type DecisionNode,
  type DecisionOption,
  type SpeculationNode,
  type TimelineNode,
} from "./timeline.js";

/**
 * The only writers of the timeline. Each one appends; none rewrites history.
 * The rule the whole feature rests on: `choose` may start a new line, but only
 * a real run produces a verdict. Nothing here can turn a projection into one.
 */

export class DecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionError";
  }
}

export type DecisionInput = {
  title: string;
  question: string;
  route: string;
  rationale?: string;
  options: DecisionOption[];
  /** Append to a specific line instead of the active one. */
  branch?: string | null;
};

function assert(issues: string[]): void {
  if (issues.length) throw new DecisionError(issues.join("；"));
}

export async function addDecision(
  repo: string,
  input: DecisionInput,
): Promise<DecisionNode> {
  const doc = {
    title: input.title,
    question: input.question,
    route: input.route,
    options: input.options,
  };
  assert(validateDecision(doc));
  const branch = input.branch ?? null;
  const node = (await appendTimeline(repo, {
    kind: "decision",
    branch,
    title: input.title,
    question: input.question,
    route: input.route,
    ...(input.rationale ? { rationale: input.rationale } : {}),
    options: input.options,
  })) as DecisionNode;
  return node;
}

export type ChooseInput = {
  decision: string;
  option: string;
  rationale?: string;
};

/**
 * Adopting an option opens a new line. It does not merge, rewrite, or bless:
 * the physical work and the next real run decide the verdict.
 */
export async function chooseOption(
  repo: string,
  input: ChooseInput,
): Promise<ChooseNode> {
  const timeline = await readTimeline(repo);
  const decision = timeline.nodes.find(
    (n): n is DecisionNode => n.kind === "decision" && n.id === input.decision,
  );
  if (!decision) throw new DecisionError(`没有这个决定：${input.decision}`);
  if (!decision.options.some((o) => o.id === input.option)) {
    throw new DecisionError(
      `决定 ${input.decision} 没有选项 ${input.option}；有：${decision.options.map((o) => o.id).join(", ")}`,
    );
  }
  const existing = timeline.nodes.find(
    (n): n is ChooseNode => n.kind === "choose" && n.decision === input.decision,
  );
  if (existing) {
    throw new DecisionError(`决定 ${input.decision} 已经选过 ${existing.option}`);
  }
  const node = (await appendTimeline(repo, {
    kind: "choose",
    decision: input.decision,
    option: input.option,
    ...(input.rationale ? { rationale: input.rationale } : {}),
  })) as ChooseNode;
  await writeHead(repo, { head: node.id, active: node.id });
  return node;
}

export type MessageInput = {
  decision: string;
  option: string;
  text?: string;
  source?: string;
};

export async function speculate(
  repo: string,
  input: MessageInput,
): Promise<SpeculationNode> {
  const timeline = await readTimeline(repo);
  const decision = timeline.nodes.find(
    (n): n is DecisionNode => n.kind === "decision" && n.id === input.decision,
  );
  if (!decision) throw new DecisionError(`没有这个决定：${input.decision}`);
  if (!decision.options.some((o) => o.id === input.option)) {
    throw new DecisionError(`决定 ${input.decision} 没有选项 ${input.option}`);
  }
  const text = (input.text ?? "").trim();
  if (!text) throw new DecisionError("speculation 需要 --text");
  return (await appendTimeline(repo, {
    kind: "speculation",
    decision: input.decision,
    option: input.option,
    text,
    source: input.source?.trim() || "human",
  })) as SpeculationNode;
}

export type ReconcileInput = {
  decision: string;
  option: string;
  predicted: string;
  realized: string;
  note?: string;
};

/**
 * A mismatch between projection and reality is first-class data, not an error
 * to hide. It is recorded, never auto-resolved.
 */
export async function reconcile(
  repo: string,
  input: ReconcileInput,
): Promise<TimelineNode> {
  if (!input.predicted.trim()) throw new DecisionError("reconcile 需要 --predicted");
  if (!input.realized.trim()) throw new DecisionError("reconcile 需要 --realized");
  return appendTimeline(repo, {
    kind: "reconcile",
    decision: input.decision,
    option: input.option,
    predicted: input.predicted.trim(),
    realized: input.realized.trim(),
    note: input.note?.trim() ?? "",
  });
}

/** Switch the line that CLI reads and that the web opens by default. */
export async function adoptLine(repo: string, chooseId: string | null): Promise<void> {
  if (chooseId) {
    const timeline = await readTimeline(repo);
    const node = timeline.nodes.find((n) => n.id === chooseId);
    if (!node) throw new DecisionError(`没有这个节点：${chooseId}`);
    if (node.kind !== "choose") {
      throw new DecisionError(`只能采纳 choose 节点，${chooseId} 是 ${node.kind}`);
    }
  }
  await writeHead(repo, { head: null, active: chooseId });
}

export type DecisionFile = {
  slug: string;
  title: string;
  question: string;
  route: string;
  rationale?: string;
  options: {
    id: string;
    label: string;
    assumption?: {
      added?: string[];
      removed?: string[];
      changedPaths?: string[];
      pins?: Record<string, boolean>;
      slots?: Record<string, "pass" | "fail">;
    };
  }[];
};

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `decision-${Date.now()}`;
}

/**
 * `latch decide` can take a JSON file, so a decision is reviewable before it is
 * appended. The file is not a store: it is an input document.
 */
export async function readDecisionFile(file: string): Promise<DecisionFile> {
  const raw = await fs.readFile(path.resolve(file), "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new DecisionError(`不是 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed || typeof parsed !== "object") throw new DecisionError("决定文件必须是对象");
  const doc = parsed as Partial<DecisionFile>;
  if (typeof doc.title !== "string" || !doc.title.trim()) {
    throw new DecisionError("决定文件缺少 title");
  }
  if (typeof doc.question !== "string" || !doc.question.trim()) {
    throw new DecisionError("决定文件缺少 question");
  }
  if (typeof doc.route !== "string" || !doc.route.trim()) {
    throw new DecisionError("决定文件缺少 route");
  }
  if (!Array.isArray(doc.options)) throw new DecisionError("决定文件缺少 options");
  const options = doc.options.map((option) => ({
    id: String(option.id ?? ""),
    label: String(option.label ?? ""),
    assumption: option.assumption ?? {},
  }));
  assert(validateDecisionOptions(options));
  return {
    slug: slugify(doc.title),
    title: doc.title,
    question: doc.question,
    route: doc.route,
    ...(doc.rationale ? { rationale: doc.rationale } : {}),
    options,
  };
}

export const DECISION_TEMPLATE = `{
  "title": "存储选型",
  "question": "这次要不要把笔记从 JSON 改成 SQLite？",
  "route": "daily",
  "rationale": "单文件已经超过 20MB，写入有丢行风险",
  "options": [
    {
      "id": "keep-json",
      "label": "继续用 JSON",
      "assumption": { "pins": { "policy.active": true } }
    },
    {
      "id": "sqlite",
      "label": "迁到 SQLite",
      "assumption": {
        "changedPaths": ["src/store.ts"],
        "added": ["+import { Database } from \\"bun:sqlite\\";"],
        "pins": { "policy.active": true }
      }
    }
  ]
}
`;

export async function writeDecisionTemplate(file?: string): Promise<string> {
  const target = file
    ? path.resolve(file)
    : path.join(os.homedir(), ".latch", `decision-${Date.now()}.json`);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, DECISION_TEMPLATE, { flag: "wx" }).catch(async (e) => {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw new DecisionError(`文件已存在：${target}`);
  });
  return target;
}

export async function appendDecisionFile(
  repo: string,
  file: string,
): Promise<DecisionNode> {
  const doc = await readDecisionFile(file);
  return addDecision(repo, {
    title: doc.title,
    question: doc.question,
    route: doc.route,
    ...(doc.rationale ? { rationale: doc.rationale } : {}),
    options: doc.options.map((option) => ({
      id: option.id,
      label: option.label,
      assumption: option.assumption ?? {},
    })),
  });
}

export async function ensureTimelineDir(repo: string): Promise<void> {
  await ensureLatchGitignore(repo);
  await fs.mkdir(path.dirname(repoLatch(repo, "timeline.jsonl")), { recursive: true });
}
