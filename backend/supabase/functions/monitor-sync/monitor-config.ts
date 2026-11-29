export const monitors: Record<string, { repo: string; prefix: string; secret: string; firstCompleteArchiveAt?: string }> = {
  social_economic: {
    repo: "uladzislaureutt-jpg/SE-monitor",
    prefix: "dashboard-bundle-social-",
    secret: "GITHUB_SE_MONITOR_TOKEN",
  },
  lukashenko: {
    repo: "vladreuth-cmd/M-Trouble",
    prefix: "dashboard-bundle-l-monitor-",
    secret: "GITHUB_L_MONITOR_TOKEN",
  },
  world_trends: {
    repo: "vogan446-commits/World-Trends-Monitor",
    prefix: "dashboard-bundle-world-trends-",
    secret: "GITHUB_WORLD_TRENDS_TOKEN",
    firstCompleteArchiveAt: "2026-11-29T09:16:00Z",
  },
  tiktok: {
    repo: "vlreuth-ctrl/TikTok-Monitor",
    prefix: "dashboard-bundle-tiktok-",
    secret: "GITHUB_TIKTOK_MONITOR_TOKEN",
  },
};
