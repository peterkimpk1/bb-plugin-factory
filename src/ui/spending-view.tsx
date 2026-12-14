// The Spending and Scorers tabs: render the metrics report's spending and
// scorers sections. The server adds them when the metrics command prints neither:
// spending from the plugin's store on the BB server host, the scorers from
// the run index. This page computes no metric of its own.
import type { ReactNode } from "react";
import { sectionReported, type DashboardSources, type HostReport, type Metrics, type Scorers, type Spending, type SpendingRow } from "../metrics";
import { BarList, type Format } from "./charts";
import { Card, ChartCard, reportedBy, sectionMetrics, Stat, Unavailable, windowOf, type View } from "./dashboard-parts";
import { compactCount, modelName, percent, plural, usd } from "./format";
import { EmptyState } from "./parts";

const tokens: Format = (value) => compactCount(value);
const dollars: Format = (value) => usd(value);
/** Axis ticks in whole dollars; the tooltip and table keep the cents. */
const axisDollars: Format = (value) => `$${compactCount(value)}`;
const UNATTRIBUTED = new Set(["Unattributed", "Unknown"]);

type Props = { metrics: Metrics; sources: DashboardSources; reports: readonly HostReport[]; view: View };

export function SpendingView({ metrics, sources, reports, view }: Props) {
  if (!sectionReported("spending", reports)) {
    return (
      <EmptyState icon="Wallet" title="No spending yet">
        Factory prices spending from its own store on the machine that runs the BB server, each time the metrics command runs there. No report has it yet; open the
        info button and press Refresh to run the command now.
      </EmptyState>
    );
  }
  const spendSource = sectionMetrics(sources.spending, metrics);
  const spending = spendSource?.spending ?? null;
  const spendNote = reportedBy(sources.spending);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total spend" value={spending === null ? "–" : usd(spending.totals.costUsd)} note={spending === null ? "Unavailable" : spending.pricing.status === "complete" ? (spendNote ?? windowOf(spending.series.days)) : "Partial: some models have no price"} />
        <Stat label="Cost per merged PR" value={usd(spending?.costPerMergedPr ?? null)} note={perPrNote(spending)} />
        <Stat label="Cache savings" value={spending === null ? "–" : usd(spending.totals.cacheSavingsUsd)} note={spending === null ? "Unavailable" : "Cache reads below the input price"} />
        <Stat label="Tokens" value={spending === null ? "–" : compactCount(spending.totals.tokens.processed)} note={tokensNote(spending)} />
      </div>

      <ChartCard
        title="Daily spend"
        series={[{ key: "cost", label: "Spend", color: "var(--s1)", values: spending?.series.costUsd ?? [] }]}
        extra={[{ key: "tokens", label: "Tokens", color: "var(--s2)", values: spending?.series.tokens ?? [], format: tokens }]}
        days={spending?.series.days ?? []}
        view={view}
        kind="bars"
        format={dollars}
        axis={axisDollars}
        source={spendNote}
        unavailable={spending === null}
      />

      <div className="grid gap-3 lg:grid-cols-2">
        <Breakdown title="By seat" rows={spending?.bySeat ?? null} view={view} source={spendNote} color="var(--s1)" />
        <Breakdown title="By stage" rows={spending?.byStage ?? null} view={view} source={spendNote} color="var(--s2)" />
        <Breakdown title="By model" rows={spending?.byModel ?? null} view={view} source={spendNote} color="var(--s3)" models />
        <Breakdown title="By epic" rows={spending?.byEpic ?? null} view={view} source={spendNote} color="var(--s4)" />
      </div>
    </div>
  );
}

/** The Scorers tab: first-pass verification, review rounds and reverted pull requests. */
export function ScorersView({ metrics, sources, reports }: Omit<Props, "view">) {
  if (!sectionReported("scorers", reports)) {
    return (
      <EmptyState icon="CircleCheck" title="No scorers yet">
        Factory scores the project's runs from its own index each time the metrics command runs. No report has them yet; open the info button and press
        Refresh to run the command now.
      </EmptyState>
    );
  }
  return <ScorersCard scorers={sectionMetrics(sources.scorers, metrics)?.scorers ?? null} source={reportedBy(sources.scorers)} />;
}

function perPrNote(spending: Spending | null): string {
  if (spending === null) return "Unavailable";
  if (spending.costPerMergedPr !== null) return `Over ${plural(spending.mergedPrs ?? 0, "merged PR")}`;
  return spending.mergedPrs === 0 ? "No merged PRs in the window" : "Needs complete spending and PR counts";
}

function tokensNote(spending: Spending | null): string {
  if (spending === null) return "Unavailable";
  const { cachedInput, output } = spending.totals.tokens;
  return `${compactCount(cachedInput)} cached, ${compactCount(output)} output`;
}

function Breakdown({ title, rows, view, source, color, models = false }: { title: string; rows: (SpendingRow & { pricingStatus?: string })[] | null; view: View; source: string | null; color: string; models?: boolean }) {
  if (rows === null) {
    return (
      <Card title={title}>
        <Unavailable />
      </Card>
    );
  }
  const label = (row: SpendingRow) => (models ? modelName(row.label) : row.label);
  return (
    <Card title={title} subtitle={source}>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No spend in the window</p>
      ) : view === "charts" ? (
        <BarList
          label={`Spend ${title.toLowerCase()}`}
          format={dollars}
          color={color}
          rows={rows.map((row) => ({
            key: row.label,
            label: label(row),
            value: row.costUsd,
            detail: row.pricingStatus === "unknown" ? "no price" : percent(row.share),
            muted: UNATTRIBUTED.has(row.label) || row.pricingStatus === "unknown",
          }))}
        />
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="py-1 text-left font-normal">{title.replace(/^By /, "").replace(/^\w/, (first) => first.toUpperCase())}</th>
              <th className="px-2 py-1 text-right font-normal">Spend</th>
              <th className="px-2 py-1 text-right font-normal">Share</th>
              <th className={models ? "px-2 py-1 text-right font-normal" : "py-1 pl-2 text-right font-normal"}>Tokens</th>
              {models ? <th className="py-1 pl-2 text-left font-normal">Price</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-t border-border">
                <td className="py-1.5">
                  <span className="block">{label(row)}</span>
                  {models && label(row) !== row.label ? <span className="block font-mono text-xs text-muted-foreground">{row.label}</span> : null}
                </td>
                <td className="px-2 text-right font-mono">{usd(row.costUsd)}</td>
                <td className="px-2 text-right font-mono">{percent(row.share)}</td>
                <td className={models ? "px-2 text-right font-mono" : "pl-2 text-right font-mono"}>{compactCount(row.tokens)}</td>
                {models ? <td className="pl-2 text-xs text-muted-foreground">{PRICE_LABELS[row.pricingStatus ?? "unknown"] ?? row.pricingStatus}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

const PRICE_LABELS: Record<string, string> = { listed: "Listed", alias: "Base model", logged: "Logged", unknown: "No price" };

function ScorersCard({ scorers, source }: { scorers: Scorers | null; source: string | null }) {
  if (scorers === null) {
    return (
      <Card title="Scorers">
        <Unavailable />
      </Card>
    );
  }
  const { firstPassVerification: first, reviewRounds: rounds, revertedPullRequests: reverted } = scorers;
  return (
    <Card title="Scorers" subtitle={source}>
      <div className="grid gap-4 divide-border sm:grid-cols-3 sm:divide-x">
        <Score
          label="First-pass verification"
          value={percent(first.rate)}
          detail={first.total === 0 ? "No verified runs" : `${first.passedFirstPass} of ${first.total} passed before any failure`}
        />
        <Score
          label="Review rounds to acceptance"
          value={rounds.median === null ? "–" : String(Number(rounds.median.toFixed(1)))}
          detail={rounds.n === null || rounds.n === 0 ? "No accepted reviews" : [rounds.p75 === null ? null : `p75 ${Number(rounds.p75.toFixed(1))}`, plural(rounds.n, "accepted run")].filter(Boolean).join(" · ")}
        />
        <Score label="Reverted pull requests" value={percent(reverted.rate)} detail={reverted.merged === 0 ? "No merged PRs" : `${reverted.reverted} of ${plural(reverted.merged, "merged PR")}`}>
          {reverted.refs.length === 0 ? null : (
            <ul className="mt-2 space-y-1 text-xs">
              {reverted.refs.map((ref) => (
                <li key={ref.number} className="flex gap-1.5">
                  <span className="shrink-0 font-mono">#{ref.number}</span>
                  <span className="min-w-0 truncate text-muted-foreground" title={ref.title}>
                    {ref.title}
                  </span>
                  <span className="ml-auto shrink-0 text-muted-foreground">by {ref.revertedBy}</span>
                </li>
              ))}
            </ul>
          )}
        </Score>
      </div>
    </Card>
  );
}

function Score({ label, value, detail, children }: { label: string; value: string; detail: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 sm:px-3 sm:first:pl-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-2xl">{value}</div>
      <div className="mt-1 text-xs text-muted-foreground">{detail}</div>
      {children}
    </div>
  );
}
