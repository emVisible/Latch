async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  return parseJson<T>(await fetch(url, init));
}

export type SkillSummary = {
  name: string;
  description: string;
  issues: string[];
};

export type SkillRecord = SkillSummary & {
  body: string;
  raw: string;
  path: string;
};

export type DomainSummary = { name: string; description: string };

export type Evidence = "recomputed" | "pins-only" | "empty";

export type ProjectedEnding = {
  exit: number;
  reason: string;
  linkId: string;
  stage: string;
  path: string[];
  status: string;
};

export type Projection = {
  route: string;
  ok: boolean;
  endings: ProjectedEnding[];
  warnings: string[];
  truncated: boolean;
  states: number;
};

export type OptionView = {
  id: string;
  label: string;
  evidence: Evidence;
  resolved: {
    exit: number;
    reason: string;
    linkId: string;
    status: string;
    pendingSlot: string | null;
    path: string[];
    assumed: string[];
  } | null;
  projection: Projection | null;
  signature: string | null;
  error: string | null;
};

export type GateView = {
  verdict: string;
  label: string;
  node: {
    at: string;
    route: string;
    exitCode: number;
    linkId: string | null;
    count: number;
    snapshotHash: string;
  };
};

export type DecisionView = {
  node: {
    id: string;
    title: string;
    question: string;
    rationale?: string;
    route: string;
    at: string;
  };
  options: OptionView[];
  chosen: string | null;
};

export type LineView = {
  branch: string | null;
  title: string;
  openedAt: string | null;
  gates: GateView[];
  decisions: DecisionView[];
  speculation: { decision: string; option: string; text: string; source: string; at: string }[];
  ending: {
    verdict: string;
    predicted: string | null;
    realized: string | null;
    diverged: boolean;
    reconcile: { predicted: string; realized: string; note: string } | null;
  };
};

export type BranchView = {
  repo: string;
  head: string | null;
  lines: LineView[];
  warnings: string[];
};

export type TimelineResponse = {
  repo: string;
  view: BranchView;
  facts: {
    routeHashes: Record<string, string>;
    cards: { name: string; status: string }[];
    hasJournal: boolean;
    journalStatus: string | null;
  };
};

export type ReposResponse = {
  current: string | null;
  targets: { id: string; label: string; path: string }[];
};

export const api = {
  listSkills: () =>
    request<{ skills: SkillSummary[] }>("/api/skills").then((r) => r.skills),
  getSkill: (name: string) => request<SkillRecord>(`/api/skills/${name}`),
  listDomains: () =>
    request<{ domains: DomainSummary[] }>("/api/domains").then((r) => r.domains),
  getDomain: (name: string) => request<unknown>(`/api/domains/${name}`),
  listRepos: () => request<ReposResponse>("/api/repos"),
  timeline: (repo: string, project = true) =>
    request<TimelineResponse>(
      `/api/timeline?repo=${encodeURIComponent(repo)}&project=${project ? "1" : "0"}`,
    ),
  timelineVerify: (repo: string) =>
    request<{ ok: boolean; broken: { line: number; reason: string }[] }>(
      `/api/timeline/verify?repo=${encodeURIComponent(repo)}`,
    ),
  createDecision: (body: {
    repo: string;
    title: string;
    question: string;
    route: string;
    rationale?: string;
    options: { id: string; label: string; assumption?: Record<string, unknown> }[];
  }) =>
    request<{ node: unknown }>("/api/timeline/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  choose: (body: { repo: string; decision: string; option: string; rationale?: string }) =>
    request<{ node: unknown }>("/api/timeline/choose", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
};
