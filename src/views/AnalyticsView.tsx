import type { DashboardOverview, PeriodDays } from "../types";
import { useI18n } from "../i18n";
import { PeriodSelector } from "../components/PeriodSelector";
import { TrendColumns } from "../components/Charts";
import { BreakdownPanel } from "../components/BreakdownPanel";
import { CoverageHealthPanel, SourceDiversityPanel } from "../components/SourceIntelligencePanel";

export function AnalyticsView({ data, period, onPeriodChange, monitorKey }: { monitorKey?: string; data: DashboardOverview | null; period: PeriodDays; onPeriodChange: (value: PeriodDays) => void }) {
  const { t, locale } = useI18n();
  const world = monitorKey === "world_trends";
  const be = locale === "be";
  return (
    <div className="view-stack">
      <section className="view-heading">
        <div><div className="eyebrow dark">{t("analytics.eyebrow")}</div><h2>{world ? "World Trends · " + t("analytics.title") : t("analytics.title")}</h2><p>{world ? (be ? "Інтэнсіўнасць публікацый і асвятленне ў рэдакцыях." : "Интенсивность публикаций и освещение в редакциях.") : t("analytics.subtitle")}</p></div>
        <PeriodSelector value={period} onChange={onPeriodChange} />
      </section>
      <section className="panel chart-panel analytics-trend"><div className="panel-head"><div><h3>{world ? (be ? "Публікацыі рэдакцый" : "Публикации редакций") : t("analytics.intensity")}</h3><p>{world ? (be ? "Па фактычным часе выхаду, без паўтораў паміж запускамі." : "По фактическому времени выхода, без повторов между запусками.") : t("analytics.intensityHelp")}</p></div></div><TrendColumns data={data?.trend ?? []} /></section>
      <section className="analytics-grid">
        {!world && <BreakdownPanel title={t("analytics.categories")} subtitle={t("analytics.categoriesHelp")} data={data?.categoryBreakdown ?? []} maxItems={12} labelKind="category" />}
        {!world && <BreakdownPanel title={t("analytics.regions")} subtitle={t("analytics.regionsHelp")} data={data?.regionBreakdown ?? []} maxItems={12} allowMap labelKind="region" />}
        <BreakdownPanel title={t("analytics.sources")} subtitle={t("analytics.sourcesHelp")} data={data?.sourceBreakdown ?? []} maxItems={16} className="span-two" />
      </section>
      <section className="analytics-intelligence-grid">
        <SourceDiversityPanel data={data?.sourceDiversity} />
        {!world && <CoverageHealthPanel data={data?.coverageHealth} />}
      </section>
      {!world && <section className="panel roadmap-card"><b>{t("analytics.next")}</b><p>{t("analytics.nextText")}</p></section>}
    </div>
  );
}
