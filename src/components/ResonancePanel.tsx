import { useState } from "react";
import type { PeriodDays, PublicationSummary, StorySummary } from "../types";
import { groupStoryRelatedByNewsroom } from "../storySourceGroups";
import { desktopApi } from "../api";
import { useI18n } from "../i18n";
import { PeriodSelector } from "./PeriodSelector";
import { PublicationCard } from "./PublicationCard";

export function ResonancePanel({
  title,
  subtitle,
  items,
  stories,
  fallback,
  period,
  onPeriodChange,
}: {
  title?: string;
  subtitle?: string;
  items: PublicationSummary[];
  stories?: StorySummary[];
  fallback: boolean;
  period: PeriodDays;
  onPeriodChange: (value: PeriodDays) => void;
}) {
  const { t, locale } = useI18n();
  const storyMode = stories !== undefined;
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const toggleSource = (key: string) => setExpandedSources((current) => ({ ...current, [key]: !current[key] }));
  return (
    <article className="panel resonance-panel">
      <div className="panel-head chart-head-with-mode">
        <div>
          <h3>{title ?? t("dashboard.resonance")}</h3>
          <p>{fallback ? t("dashboard.resonanceFallback") : (subtitle ?? t("dashboard.resonanceHelp"))}</p>
        </div>
        <PeriodSelector value={period} onChange={onPeriodChange} compact />
      </div>
      {storyMode ? <div className="story-list">
        {stories.length === 0
          ? <div className="empty-state">{t("common.noData")}</div>
          : stories.map((story, storyIndex) => {
            const relatedGroups = groupStoryRelatedByNewsroom(story.publications, story.representative.id);
            return <article className="story-card" key={`${story.representative.id}-${storyIndex}`}>
              <div className="story-primary-meta"><b>{story.representative.source}</b>{story.representative.region && <span>{story.representative.region}</span>}</div>
              <button className="story-title" onClick={() => desktopApi.openUrl(story.representative.url).catch(() => undefined)}>{story.title}</button>
              {relatedGroups.length > 0 && <div className="story-related">
                <strong>{locale === "be" ? "Таксама апублікавалі" : "Также опубликовали"}</strong>
                {relatedGroups.map((group) => {
                  const expandedKey = `${story.representative.documentUid}:${group.key}`;
                  const detailsId = `story-source-${story.representative.id}-${group.lead.id}`;
                  const isExpanded = Boolean(expandedSources[expandedKey]);
                  return <div className="story-related-newsroom" key={group.key}>
                    <div className="story-related-newsroom-head">
                      <button type="button" className="story-related-lead" onClick={() => void desktopApi.openUrl(group.lead.url).catch(() => undefined)}>
                        <span>{group.source}</span><b>{group.lead.title}</b>
                      </button>
                      {group.additional.length > 0 && <button type="button" className="story-related-more"
                        aria-expanded={isExpanded} aria-controls={detailsId}
                        title={locale === "be" ? "Паказаць астатнія матэрыялы гэтай рэдакцыі" : "Показать остальные материалы этой редакции"}
                        onClick={() => toggleSource(expandedKey)}>
                        {isExpanded ? (locale === "be" ? "Згарнуць" : "Свернуть")
                          : (locale === "be" ? `Яшчэ ${group.additional.length}` : `Ещё ${group.additional.length}`)}
                      </button>}
                    </div>
                    {isExpanded && <div id={detailsId} className="story-related-newsroom-extra">
                      {group.additional.map((item) => <button type="button" key={item.id}
                        onClick={() => void desktopApi.openUrl(item.url).catch(() => undefined)}>
                        <span>{group.source}</span><b>{item.title}</b>
                      </button>)}
                    </div>}
                  </div>;
                })}
              </div>}
            </article>;
          })}
      </div> : <div className="resonance-list">
        {items.length === 0
          ? <div className="empty-state">{t("common.noData")}</div>
          : items.map((item) => <PublicationCard item={item} compact key={item.id} />)}
      </div>}
    </article>
  );
}
