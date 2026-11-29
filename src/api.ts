import type { EventReport } from "./eventReport";
import { invoke } from "@tauri-apps/api/core";
import type {
  ArchiveFacets,
  ArchivePage,
  ArchiveQuery,
  DatabaseStats,
  DashboardOverview,
  WorldTrendsOverview,
  EditorialSource,
  ImportResult,
  RunPublication,
  RunSummary,
  SourceSummary,
  SyncResult,
  PublicationModerationSnapshot,
  PublicationSummary,
  ReportExportItem,
  FullTextHydrationResult,
  KnownSourceArticleResult,
  KnownSourceMetadataResult,
  TikTokTranscriptResult,
} from "./types";

let activeMonitorKey = "social_economic";

export const desktopApi = {
  worldTrends: (periodDays: 1 | 3 | 7) => invoke<WorldTrendsOverview>("get_world_trends_overview", { periodDays }),
  setActiveMonitorKey: (monitorKey: string) => { activeMonitorKey = monitorKey; },
  activeMonitorKey: () => activeMonitorKey,
  stats: () => invoke<DatabaseStats>("get_database_stats", { monitorKey: activeMonitorKey }),
  performanceReport: () => invoke<string>("get_performance_report"),
  recordUiLongtask: (monitorKey: string, elapsedMs: number) => invoke<void>("record_ui_longtask", { monitorKey, elapsedMs }),
  statsFor: (monitorKey: string) => invoke<DatabaseStats>("get_database_stats", { monitorKey }),
  runs: () => invoke<RunSummary[]>("list_runs", { monitorKey: activeMonitorKey }),
  runsFor: (monitorKey: string) => invoke<RunSummary[]>("list_runs", { monitorKey }),
  lMonitorRunPublications: (runId: number) =>
    invoke<RunPublication[]>("list_l_monitor_run_publications", { runId }),
  importBundle: (path: string) =>
    invoke<ImportResult>("import_dashboard_bundle", { path }),
  readNetworksJsonl: (path: string) => invoke<string>("read_networks_jsonl", { path }),
  syncTikTokBundles: (baseUrl: string, anonKey: string, accessToken: string, knownRuns: number[]) =>
    invoke<{ bundles: Array<{ runNumber: number; cardsJsonl: string }>; latestRemoteRun: number | null;
      checkedArtifacts: number; alreadyPresent: number; errors: string[] }>(
      "sync_tiktok_network_bundles", { baseUrl, anonKey, accessToken, knownRuns }),

  dashboardFor: (monitorKey: string, periodDays: number | null) => invoke<DashboardOverview>("get_dashboard_overview", { monitorKey, periodDays }),
  dashboard: (periodDays: number | null) =>
    invoke<DashboardOverview>("get_dashboard_overview", {
      monitorKey: activeMonitorKey,
      periodDays,
    }),
  archiveFacetsFor: (monitorKey: string) => invoke<ArchiveFacets>("get_archive_facets", { monitorKey }),
  archiveFacets: () =>
    invoke<ArchiveFacets>("get_archive_facets", { monitorKey: activeMonitorKey }),
  archive: (options: ArchiveQuery = {}) =>
    invoke<ArchivePage>("list_publications", {
      monitorKey: options.monitorKey ?? activeMonitorKey,
      query: options.query ?? "",
      periodDays: options.periodDays ?? null,
      category: options.category ?? "",
      region: options.region ?? "",
      source: options.source ?? "",
      sources: options.sources ?? [],
      sort: options.sort ?? "newest",
      limit: options.limit ?? 50,
      offset: options.offset ?? 0,
    }),
  topicBucketPublications: (category: string, bucket: string, limit = 8) =>
    invoke<PublicationSummary[]>("list_topic_bucket_publications", {
      monitorKey: activeMonitorKey,
      category,
      bucket,
      limit,
    }),
  search: (query: string, limit = 12) =>
    invoke<ArchivePage>("list_publications", {
      monitorKey: activeMonitorKey,
      query,
      periodDays: null,
      category: "",
      region: "",
      source: "",
      sources: [],
      sort: "newest",
      limit,
      offset: 0,
    }),
  sourcesFor: (monitorKey: string, periodDays: number | null = 30) => invoke<SourceSummary[]>("list_sources", { monitorKey, periodDays }),
  sources: (periodDays: number | null = 30) =>
    invoke<SourceSummary[]>("list_sources", { monitorKey: activeMonitorKey, periodDays }),
  editorialSource: (documentUid: string) =>
    invoke<EditorialSource | null>("get_editorial_source", { monitorKey: activeMonitorKey, documentUid }),
  hydrateReportFullTexts: (documentUids: string[]) =>
    invoke<FullTextHydrationResult[]>("hydrate_report_full_texts", { monitorKey: activeMonitorKey, documentUids }),
  fetchKnownSourceArticle: (url: string) => invoke<KnownSourceArticleResult>("fetch_known_source_article", { url }),
  resolveKnownSource: (url: string) => invoke<KnownSourceMetadataResult>("resolve_known_source_article", { url }),
  readClipboardText: () => invoke<string>("read_clipboard_text"),
  writeClipboardText: (text: string) => invoke<void>("write_clipboard_text", { text }),
  exportReport: (path: string, date: string, items: ReportExportItem[], monitorKey = activeMonitorKey) =>
    invoke<void>("export_report_docx", { path, date, items, monitorKey }),
  exportEventReport: (path: string, report: EventReport) => invoke<void>("export_event_report_docx", { path, report }),
  exportWReview: (path: string, text: string, sourceNames: string[], sectionTitles: string[], boldPhrases: string[], sourceLinks: {name:string;url:string}[]) => invoke<void>("export_w_review_docx", { path, text, sourceNames, sectionTitles, boldPhrases, sourceLinks }),
  extractWReviewSample: (path: string) => invoke<string>("extract_w_review_sample", { path }),
  exportTikTokMultiTranscript: (path: string, items: Array<{ url: string; text: string; imageText: string; comments: string[] }>) =>
    invoke<void>("export_tiktok_multi_docx", { path, items }),
  exportTikTokTranscript: (path: string, text: string, comments: string[], accents: string[]) =>
    invoke<void>("export_tiktok_transcript_docx", { path, text, comments, accents }),
  syncLNewsAssistant: (baseUrl:string,anonKey:string,accessToken:string) => invoke<number>("sync_l_news_assistant",{baseUrl,anonKey,accessToken}),
  syncServer: (baseUrl: string, anonKey: string, accessToken: string) =>
    invoke<SyncResult>("sync_server_artifacts", { baseUrl, anonKey, accessToken, monitorKey: activeMonitorKey }),
  syncServerFor: (monitorKey: string, baseUrl: string, anonKey: string, accessToken: string) =>
    invoke<SyncResult>("sync_server_artifacts", { baseUrl, anonKey, accessToken, monitorKey }),
  replaceModerationSnapshotFor: (monitorKey: string, snapshot: PublicationModerationSnapshot) =>
    invoke<void>("replace_moderation_snapshot", { monitorKey, flags: snapshot.flags, exclusions: snapshot.exclusions }),
  replaceModerationSnapshot: (snapshot: PublicationModerationSnapshot) =>
    invoke<void>("replace_moderation_snapshot", { monitorKey: activeMonitorKey, flags: snapshot.flags, exclusions: snapshot.exclusions }),
  getSetting: (key: string) => invoke<string | null>("get_app_setting", { key }),
  setSetting: (key: string, value: string) => invoke<void>("set_app_setting", { key, value }),
  deleteSetting: (key: string) => invoke<void>("delete_app_setting", { key }),
  recognizeVideoScreenshot: (path: string, baseUrl: string, anonKey: string, accessToken: string) =>
    invoke<string>("recognize_video_screenshot", { path, baseUrl, anonKey, accessToken }),
  transcribeLocalVideo: (path: string, baseUrl: string, anonKey: string, accessToken: string) =>
    invoke<TikTokTranscriptResult>("transcribe_local_video", { path, baseUrl, anonKey, accessToken }),
  transcribeTikTok: (url: string, baseUrl: string, anonKey: string, accessToken: string) =>
    invoke<TikTokTranscriptResult>("transcribe_tiktok_url", { url, baseUrl, anonKey, accessToken }),
  openUrl: (url: string) => invoke<void>("open_external_url", { url }),
};
