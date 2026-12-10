import { useEffect, useState } from "react";
import { api, type BranchView, type DecisionView, type GateView, type LineView, type OptionView, type TimelineResponse } from "../api";

/**
 * Spine & Lanes: a fixed vertical rail of full-width text cards, one node per
 * row. Alternatives fan into side lanes. Gates interrupt the rail as full-width
 * bands. A line's ending is a two-part card: the observed verdict, then a
 * dashed inset panel for the projection. The split is structural, not a label:
 * it survives grayscale and screenshots.
 */

const VERDICT_LABEL: Record<string, string> = {
  passed: "PASS",
  blocked: "BLOCKED",
  failed: "FAILED",
  "awaiting-slot": "NEEDS SLOT",
  unobserved: "UNOBSERVED",
};

function verdictClass(verdict: string): string {
  if (verdict === "passed") return "v-pass";
  if (verdict === "blocked") return "v-block";
  if (verdict === "failed") return "v-fail";
  if (verdict === "awaiting-slot") return "v-wait";
  return "v-none";
}

function endingSignature(option: OptionView): string {
  if (option.error) return "不可行";
  if (option.resolved) return `${option.resolved.status}:${option.resolved.linkId}`;
  return "未投影";
}

function resolvedReason(option: OptionView): string | null {
  return option.resolved?.reason ?? option.error ?? null;
}

function evidenceLabel(evidence: string): string {
  if (evidence === "recomputed") return "重算";
  if (evidence === "pins-only") return "仅钉假设";
  return "无假设";
}

function GateBand({ gate }: { gate: GateView }) {
  const label = VERDICT_LABEL[gate.verdict] ?? gate.verdict;
  return (
    <div className={`gate-band ${verdictClass(gate.verdict)}`} data-verdict={gate.verdict}>
      <span className="gate-node" aria-hidden="true">
        {gate.verdict === "passed" ? "✓" : gate.verdict === "blocked" ? "■" : gate.verdict === "awaiting-slot" ? "?" : "!"}
      </span>
      <span className="gate-name">{gate.label}</span>
      <span className="gate-verdict">{label}</span>
      {gate.node.count > 1 ? <span className="gate-count">×{gate.node.count}</span> : null}
    </div>
  );
}

function EndingCard({ line }: { line: LineView }) {
  const ending = line.ending;
  const verdict = VERDICT_LABEL[ending.verdict] ?? ending.verdict;
  return (
    <div className="ending">
      <div className="ending-observed">
        <span className={`badge ${verdictClass(ending.verdict)}`}>{verdict}</span>
        <span className="ending-caption">Observed</span>
        {ending.realized ? <code className="ending-sig">{ending.realized}</code> : null}
        {ending.diverged ? <span className="diverged">与预测分歧</span> : null}
      </div>
      {ending.predicted || ending.reconcile ? (
        <div className="ending-projection" aria-label="Speculative projection">
          <span className="projection-tag">SPECULATIVE PROJECTION</span>
          {ending.predicted ? (
            <p className="projection-line">
              曾预测 <code>{ending.predicted}</code>
            </p>
          ) : null}
          {ending.reconcile ? (
            <p className="projection-line">
              现实 <code>{ending.reconcile.realized}</code>
              {ending.reconcile.note ? ` · ${ending.reconcile.note}` : null}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="ending-projection is-empty">
          <span className="projection-tag">SPECULATIVE PROJECTION</span>
          <p className="projection-line">这条线还没有记录任何预测。预测不等于判定。</p>
        </div>
      )}
    </div>
  );
}

function DecisionRow({
  decision,
  repo,
  onChoose,
}: {
  decision: DecisionView;
  repo: string;
  onChoose: (decision: string, option: string) => void;
}) {
  return (
    <div className="decision">
      <div className="decision-head">
        <span className="kind-tag">DECISION</span>
        <h3>{decision.node.title}</h3>
        <p className="decision-question">{decision.node.question}</p>
        {decision.node.rationale ? <p className="decision-why">{decision.node.rationale}</p> : null}
      </div>
      <ul className="options">
        {decision.options.map((option) => {
          const chosen = decision.chosen === option.id;
          return (
            <li key={option.id} className={chosen ? "option is-chosen" : "option"}>
              <div className="option-main">
                <span className="option-mark" aria-hidden="true">
                  {chosen ? "▶" : "·"}
                </span>
                <span className="option-label">{option.label}</span>
                <span className="option-evidence">{evidenceLabel(option.evidence)}</span>
              </div>
              <code className={`option-ending ${verdictClass(option.resolved?.status ?? "")}`}>
                {endingSignature(option)}
              </code>
              {resolvedReason(option) ? (
                <p className={option.error ? "option-error" : "option-reason"}>{resolvedReason(option)}</p>
              ) : null}
              {option.resolved?.assumed.length ? (
                <p className="option-assumed">
                  这些原子未知，按假处理：{option.resolved.assumed.join("、")}
                </p>
              ) : null}
              {!decision.chosen ? (
                <button
                  type="button"
                  className="btn btn-ghost option-choose"
                  onClick={() => onChoose(decision.node.id, option.id)}
                >
                  采纳这条线
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {decision.chosen ? (
        <p className="decision-taken">
          已选 {decision.chosen}。真实 run 的结论在下面的门禁带里，投影不替它作证。
        </p>
      ) : null}
      {!decision.chosen ? (
        <p className="decision-taken muted">
          还没有选。投影是按当前事实重算的设想，采纳之后才会有真实 run。
        </p>
      ) : null}
      <input type="hidden" value={repo} />
    </div>
  );
}

function LineColumn({
  line,
  repo,
  onChoose,
  index,
}: {
  line: LineView;
  repo: string;
  onChoose: (decision: string, option: string) => void;
  index: number;
}) {
  return (
    <section className={`line ${line.branch ? "is-branch" : "is-mainline"}`} aria-label={line.title}>
      <header className="line-head">
        <span className="line-index">{index === 0 ? "MAIN" : `LANE ${index}`}</span>
        <h2>{line.title}</h2>
        {line.openedAt ? <time className="line-time">{line.openedAt.slice(0, 19).replace("T", " ")}</time> : null}
      </header>
      <div className="line-body">
        {line.decisions.map((decision) => (
          <DecisionRow key={decision.node.id} decision={decision} repo={repo} onChoose={onChoose} />
        ))}
        {line.gates.map((gate) => (
          <GateBand key={`${gate.node.at}-${gate.label}`} gate={gate} />
        ))}
        {line.speculation.map((item) => (
          <div key={`${item.at}-${item.decision}`} className="speculation">
            <span className="speculation-tag">设想 · {item.source}</span>
            <p>{item.text}</p>
          </div>
        ))}
        {line.decisions.length === 0 && line.gates.length === 0 ? (
          <p className="empty-lane">这条线还没有任何记录。</p>
        ) : null}
      </div>
      <EndingCard line={line} />
    </section>
  );
}

export function TimelinePage() {
  const [repos, setRepos] = useState<{ id: string; label: string; path: string }[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .listRepos()
      .then((res) => {
        setRepos(res.targets);
        setRepo(res.current ?? res.targets[0]?.path ?? null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, []);

  useEffect(() => {
    if (!repo) return;
    let live = true;
    api
      .timeline(repo)
      .then((res) => {
        if (!live) return;
        setData(res);
        setError(null);
      })
      .catch((e) => {
        if (!live) return;
        setError(e instanceof Error ? e.message : "加载失败");
      });
    return () => {
      live = false;
    };
  }, [repo]);

  async function choose(decision: string, option: string) {
    if (!repo) return;
    setBusy(true);
    try {
      await api.choose({ repo, decision, option });
      const res = await api.timeline(repo);
      setData(res);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "采纳失败");
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) return <p className="err">{error}</p>;

  return (
    <div>
      <p className="kicker">Timeline</p>
      <h1>时间线</h1>
      <p className="lede">
        一条线是你走过的决定与门禁。旁边的线是「如果当初选了另一条」的设想。判定只来自真实
        run，投影永远标 SPECULATIVE PROJECTION。
      </p>

      <div className="row" style={{ marginTop: 20 }}>
        <label className="field">
          <span>仓库</span>
          <select
            className="control"
            value={repo ?? ""}
            onChange={(e) => setRepo(e.target.value)}
          >
            {repos.length === 0 ? <option value="">没有登记任何仓库</option> : null}
            {repos.map((item) => (
              <option key={item.id} value={item.path}>
                {item.label} · {item.path}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? <p className="err">{error}</p> : null}
      {data?.view.warnings.length ? (
        <div className="warnings">
          {data.view.warnings.map((warning) => (
            <p key={warning} className="warn-line">⚠ {warning}</p>
          ))}
        </div>
      ) : null}

      {data && data.view.lines.length === 0 ? (
        <section className="panel" style={{ marginTop: 24 }}>
          <h2 className="step-label">还没有决定</h2>
          <p className="step-status">
            用 <code>latch decide --cwd {data.repo} --file decision.json</code> 记录一个带选项的决定。
            记录之后，各选项按当前事实重算的投影会显示在这里。
          </p>
        </section>
      ) : null}

      {!repo && !error ? (
        <section className="panel empty-state" style={{ marginTop: 24 }}>
          <h2 className="step-label">先登记一个仓库</h2>
          <p className="step-status">
            时间线读的是目标仓库里的 <code>.latch/</code>。Web 只接受已登记的仓库，
            所以先在终端里运行其中一条：
          </p>
          <pre className="log mono empty-commands">{`latch init --cwd <repo>
# 或
latch target add <repo> --id <短名>`}</pre>
          <p className="step-status">
            登记之后刷新本页，仓库会出现在上面的下拉框里。此页只读时间线并记录决定，
            不会初始化仓库，也不会安装 hook。
          </p>
        </section>
      ) : null}

      <div className={data && data.view.lines.length > 1 ? "lanes" : "lanes single"}>
        {data?.view.lines.map((line, index) => (
          <LineColumn key={line.branch ?? "main"} line={line} repo={data.repo} onChoose={choose} index={index} />
        ))}
      </div>

      {data ? (
        <footer className="facts">
          <span>
            路由哈希：{Object.entries(data.facts.routeHashes).map(([k, v]) => `${k}=${v}`).join(" · ") || "(无)"}
          </span>
          <span>
            {data.facts.hasJournal ? `当前回执 ${data.facts.journalStatus}` : "还没有回执"}
          </span>
          <span>已闩卡片 {data.facts.cards.filter((c) => c.status === "latched").length} / {data.facts.cards.length}</span>
          {busy ? <span>写入中…</span> : null}
        </footer>
      ) : null}
    </div>
  );
}
