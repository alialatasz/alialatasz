import fs from "node:fs/promises";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "alialatasz";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const ROOT_DIR = process.cwd();
const ASSETS_DIR = path.join(ROOT_DIR, "assets");
const README_PATH = path.join(ROOT_DIR, "README.md");

const START_MARKER = "<!-- METRICS:START -->";
const END_MARKER = "<!-- METRICS:END -->";

const THEMES = {
  dark: {
    bg: "#0F172A",
    bgAlt: "#111C33",
    border: "#1E293B",
    title: "#38BDF8",
    accent: "#818CF8",
    text: "#F8FAFC",
    muted: "#94A3B8",
    track: "#1E293B",
    grid: "#1E293B",
    areaTop: "#38BDF8",
    areaTopOpacity: "0.35",
    areaBottomOpacity: "0.02",
  },
  light: {
    bg: "#FFFFFF",
    bgAlt: "#F8FAFC",
    border: "#CBD5E1",
    title: "#0284C7",
    accent: "#4F46E5",
    text: "#0F172A",
    muted: "#475569",
    track: "#E2E8F0",
    grid: "#E2E8F0",
    areaTop: "#0284C7",
    areaTopOpacity: "0.24",
    areaBottomOpacity: "0.02",
  },
};

const LANG_COLORS = {
  TypeScript: "#3178C6",
  JavaScript: "#F7DF1E",
  Dart: "#00B4AB",
  Java: "#ED8B00",
  HTML: "#E34F26",
  CSS: "#563D7C",
  C: "#555555",
  "C++": "#F34B7D",
  Python: "#3572A5",
  Shell: "#89E051",
};

const FONT_SANS = "'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif";
const FONT_MONO = "'Cascadia Code', 'Fira Code', ui-monospace, monospace";

/**
 * Escape text for safe XML/SVG interpolation.
 */
function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Fetch JSON from GitHub REST API with optional bearer authentication.
 */
async function fetchGitHubJson(url) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `${USERNAME}-profile-updater`,
  };
  if (GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} for ${url}: ${res.statusText}`);
  }
  return res.json();
}

/**
 * Fetch full contribution calendar & totals via GitHub GraphQL when GITHUB_TOKEN is available.
 */
async function fetchGraphQLStats() {
  if (!GITHUB_TOKEN) return null;
  const query = `
    query($login: String!) {
      user(login: $login) {
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
          restrictedContributionsCount
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                date
                contributionCount
              }
            }
          }
        }
      }
    }
  `;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": `${USERNAME}-profile-updater`,
    },
    body: JSON.stringify({ query, variables: { login: USERNAME } }),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  return payload?.data?.user?.contributionsCollection || null;
}

/**
 * Fallback 30-day activity series from public GitHub Events API when running without GITHUB_TOKEN.
 */
async function fetchFallbackActivityDays() {
  const days = [];
  const counts = new Map();
  const today = new Date();

  for (let i = 29; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const key = d.toISOString().slice(0, 10);
    counts.set(key, 0);
    days.push({ date: key, count: 0 });
  }

  try {
    const events = await fetchGitHubJson(
      `https://api.github.com/users/${USERNAME}/events/public?per_page=100`
    );
    for (const ev of events) {
      const key = String(ev.created_at || "").slice(0, 10);
      if (!counts.has(key)) continue;
      const weight =
        ev.type === "PushEvent" ? Math.max(1, ev.payload?.size || 1) : 1;
      counts.set(key, counts.get(key) + weight);
    }
    return days.map((d) => ({ date: d.date, count: counts.get(d.date) || 0 }));
  } catch {
    return days;
  }
}

/**
 * Aggregate exact language byte counts across non-fork public repositories.
 */
async function aggregateLanguages(repos) {
  const nonForks = repos.filter((r) => !r.fork);
  const totals = new Map();

  const entries = await Promise.all(
    nonForks.map(async (repo) => {
      try {
        return await fetchGitHubJson(repo.languages_url);
      } catch {
        return {};
      }
    })
  );

  for (const langMap of entries) {
    for (const [lang, bytes] of Object.entries(langMap)) {
      totals.set(lang, (totals.get(lang) || 0) + bytes);
    }
  }

  const grandTotal = [...totals.values()].reduce((acc, v) => acc + v, 0) || 1;
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, bytes]) => ({
      name,
      bytes,
      pct: (bytes / grandTotal) * 100,
      color: LANG_COLORS[name] || "#64748B",
    }));
}

/**
 * Render the GitHub Overview Stats SVG (540x210).
 */
function renderStatsSvg(mode, stats) {
  const t = THEMES[mode];
  const rows = [
    { label: "Total Contributions", value: stats.contributionsLabel, icon: "◆" },
    { label: "Public Repositories", value: String(stats.publicRepos), icon: "◈" },
    { label: "Total Commits (Year)", value: stats.commitsLabel, icon: "●" },
    { label: "Pull Requests & Issues", value: stats.prIssueLabel, icon: "▲" },
  ];

  const rowSvg = rows
    .map((row, idx) => {
      const y = 78 + idx * 32;
      return `
  <text x="28" y="${y}" fill="${idx % 2 === 0 ? t.title : t.accent}" font-family="${FONT_MONO}" font-size="12">${row.icon}</text>
  <text x="50" y="${y}" fill="${t.muted}" font-family="${FONT_SANS}" font-size="13.5" font-weight="500">${esc(row.label)}</text>
  <text x="512" y="${y}" text-anchor="end" fill="${t.text}" font-family="${FONT_MONO}" font-size="14" font-weight="700">${esc(row.value)}</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 210" width="100%" height="100%" fill="none" role="img" aria-label="GitHub Overview Stats">
  <rect x="1" y="1" width="538" height="208" rx="14" fill="${t.bg}" stroke="${t.border}" stroke-width="1.5" />
  <rect x="24" y="22" width="36" height="3" rx="1.5" fill="${t.title}" />
  <text x="24" y="46" fill="${t.title}" font-family="${FONT_SANS}" font-size="16" font-weight="700">GitHub Engineering Stats</text>
  <text x="516" y="46" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="11">@${esc(USERNAME)}</text>
  <line x1="24" y1="58" x2="516" y2="58" stroke="${t.border}" stroke-width="1" />${rowSvg}
</svg>
`;
}

/**
 * Render the Top Languages Breakdown SVG (460x210).
 */
function renderLangsSvg(mode, langs) {
  const t = THEMES[mode];
  const barWidth = 412;
  let offset = 0;

  const segments = langs
    .map((lang) => {
      const w = Math.max(4, (lang.pct / 100) * barWidth);
      const seg = `<rect x="${24 + offset}" y="72" width="${w.toFixed(1)}" height="10" fill="${lang.color}" />`;
      offset += w;
      return seg;
    })
    .join("");

  const legend = langs
    .map((lang, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = col === 0 ? 24 : 240;
      const y = 112 + row * 30;
      return `
  <circle cx="${x + 6}" cy="${y - 4}" r="4.5" fill="${lang.color}" />
  <text x="${x + 18}" y="${y}" fill="${t.text}" font-family="${FONT_SANS}" font-size="12.5" font-weight="600">${esc(lang.name)}</text>
  <text x="${x + 190}" y="${y}" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="11.5">${lang.pct.toFixed(1)}%</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 210" width="100%" height="100%" fill="none" role="img" aria-label="Top Languages Breakdown">
  <defs>
    <clipPath id="barClip_${mode}">
      <rect x="24" y="72" width="${barWidth}" height="10" rx="5" />
    </clipPath>
  </defs>
  <rect x="1" y="1" width="458" height="208" rx="14" fill="${t.bg}" stroke="${t.border}" stroke-width="1.5" />
  <rect x="24" y="22" width="36" height="3" rx="1.5" fill="${t.accent}" />
  <text x="24" y="46" fill="${t.title}" font-family="${FONT_SANS}" font-size="16" font-weight="700">Most Used Languages</text>
  <text x="436" y="46" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="11">By Code Volume</text>
  <rect x="24" y="72" width="${barWidth}" height="10" rx="5" fill="${t.track}" />
  <g clip-path="url(#barClip_${mode})">${segments}</g>${legend}
</svg>
`;
}

/**
 * Render the 30-Day Contribution Activity Area Chart SVG (1000x220).
 */
function renderActivitySvg(mode, days) {
  const t = THEMES[mode];
  const chartX = 56;
  const chartY = 66;
  const chartW = 910;
  const chartH = 112;
  const maxCount = Math.max(4, ...days.map((d) => d.count));

  const points = days.map((d, i) => {
    const x = chartX + (i / Math.max(1, days.length - 1)) * chartW;
    const y = chartY + chartH - (d.count / maxCount) * (chartH - 10);
    return { x, y, ...d };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${chartY + chartH} L ${points[0].x.toFixed(1)} ${chartY + chartH} Z`;

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = chartY + chartH - ratio * (chartH - 10);
      const val = Math.round(ratio * maxCount);
      return `
  <line x1="${chartX}" y1="${y.toFixed(1)}" x2="${chartX + chartW}" y2="${y.toFixed(1)}" stroke="${t.grid}" stroke-width="1" stroke-dasharray="4 4" />
  <text x="${chartX - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="10.5">${val}</text>`;
    })
    .join("");

  const dots = points
    .filter((p) => p.count > 0)
    .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${t.accent}" stroke="${t.bg}" stroke-width="1.5" />`)
    .join("");

  const total30 = days.reduce((acc, d) => acc + d.count, 0);
  const startLabel = days[0]?.date?.slice(5) || "";
  const midLabel = days[Math.floor(days.length / 2)]?.date?.slice(5) || "";
  const endLabel = days[days.length - 1]?.date?.slice(5) || "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 220" width="100%" height="100%" fill="none" role="img" aria-label="30-Day Contribution Activity Graph">
  <defs>
    <linearGradient id="areaGrad_${mode}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${t.areaTop}" stop-opacity="${t.areaTopOpacity}" />
      <stop offset="100%" stop-color="${t.areaTop}" stop-opacity="${t.areaBottomOpacity}" />
    </linearGradient>
  </defs>
  <rect x="1" y="1" width="998" height="218" rx="14" fill="${t.bg}" stroke="${t.border}" stroke-width="1.5" />
  <rect x="28" y="22" width="42" height="3" rx="1.5" fill="${t.title}" />
  <text x="28" y="46" fill="${t.title}" font-family="${FONT_SANS}" font-size="16" font-weight="700">30-Day Contribution Activity</text>
  <text x="972" y="46" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="11.5">${total30} contributions in last 30 days</text>${gridLines}
  <path d="${areaPath}" fill="url(#areaGrad_${mode})" />
  <path d="${linePath}" stroke="${t.title}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />${dots}
  <text x="${chartX}" y="202" fill="${t.muted}" font-family="${FONT_MONO}" font-size="10.5">${esc(startLabel)}</text>
  <text x="${chartX + chartW / 2}" y="202" text-anchor="middle" fill="${t.muted}" font-family="${FONT_MONO}" font-size="10.5">${esc(midLabel)}</text>
  <text x="${chartX + chartW}" y="202" text-anchor="end" fill="${t.muted}" font-family="${FONT_MONO}" font-size="10.5">${esc(endLabel)}</text>
</svg>
`;
}

/**
 * Format UTC timestamp into a clean Asia/Jakarta (WIB) date string.
 */
function formatSyncTimestamp(date = new Date()) {
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
  return `${formatted} (WIB)`;
}

/**
 * Build the replacement metrics block for README.md.
 */
function buildMetricsBlock(user, repos, langs) {
  const nonForkRepos = repos.filter((repo) => !repo.fork);
  const topLanguages = langs.slice(0, 4).map((l) => l.name).join(" · ");

  const latestRepo = [...nonForkRepos].sort(
    (a, b) => new Date(b.pushed_at).getTime() - new Date(a.pushed_at).getTime()
  )[0];

  const latestRepoLabel = latestRepo
    ? `<a href="${latestRepo.html_url}"><code>${latestRepo.name}</code></a>`
    : "<code>alialatasz</code>";

  return `${START_MARKER}
<table width="100%">
  <tr>
    <td width="25%" align="center">
      <strong>${user.public_repos}</strong><br />
      <sub>Public Repositories</sub>
    </td>
    <td width="25%" align="center">
      <strong>${topLanguages || "TypeScript · Dart · Java"}</strong><br />
      <sub>Core Languages</sub>
    </td>
    <td width="25%" align="center">
      <strong>${latestRepoLabel}</strong><br />
      <sub>Latest Active Repo</sub>
    </td>
    <td width="25%" align="center">
      <strong>${formatSyncTimestamp()}</strong><br />
      <sub>Auto-Synced</sub>
    </td>
  </tr>
</table>
${END_MARKER}`;
}

async function main() {
  const readme = await fs.readFile(README_PATH, "utf8");
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error("Could not find valid METRICS markers in README.md");
  }

  const [user, repos, graphqlStats] = await Promise.all([
    fetchGitHubJson(`https://api.github.com/users/${USERNAME}`),
    fetchGitHubJson(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=updated`),
    fetchGraphQLStats(),
  ]);

  const langs = await aggregateLanguages(repos);

  let activityDays;
  let statsSummary;

  if (graphqlStats) {
    const flatDays = graphqlStats.contributionCalendar.weeks
      .flatMap((w) => w.contributionDays)
      .slice(-30)
      .map((d) => ({ date: d.date, count: d.contributionCount }));
    activityDays = flatDays;
    statsSummary = {
      publicRepos: user.public_repos,
      contributionsLabel: String(graphqlStats.contributionCalendar.totalContributions),
      commitsLabel: String(
        graphqlStats.totalCommitContributions + graphqlStats.restrictedContributionsCount
      ),
      prIssueLabel: `${graphqlStats.totalPullRequestContributions} PRs · ${graphqlStats.totalIssueContributions} Issues`,
    };
  } else {
    activityDays = await fetchFallbackActivityDays();
    const recent30 = activityDays.reduce((acc, d) => acc + d.count, 0);
    statsSummary = {
      publicRepos: user.public_repos,
      contributionsLabel: `${recent30} (30d public)`,
      commitsLabel: "Synced via Actions",
      prIssueLabel: `${user.followers} ${user.followers === 1 ? "Follower" : "Followers"}`,
    };
  }

  await fs.mkdir(ASSETS_DIR, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(ASSETS_DIR, "stats-dark.svg"), renderStatsSvg("dark", statsSummary), "utf8"),
    fs.writeFile(path.join(ASSETS_DIR, "stats-light.svg"), renderStatsSvg("light", statsSummary), "utf8"),
    fs.writeFile(path.join(ASSETS_DIR, "langs-dark.svg"), renderLangsSvg("dark", langs), "utf8"),
    fs.writeFile(path.join(ASSETS_DIR, "langs-light.svg"), renderLangsSvg("light", langs), "utf8"),
    fs.writeFile(path.join(ASSETS_DIR, "activity-dark.svg"), renderActivitySvg("dark", activityDays), "utf8"),
    fs.writeFile(path.join(ASSETS_DIR, "activity-light.svg"), renderActivitySvg("light", activityDays), "utf8"),
  ]);

  const updatedBlock = buildMetricsBlock(user, repos, langs);
  const nextReadme =
    readme.slice(0, startIdx) +
    updatedBlock +
    readme.slice(endIdx + END_MARKER.length);

  if (nextReadme !== readme) {
    await fs.writeFile(README_PATH, nextReadme, "utf8");
  }

  console.log("Successfully generated local analytics SVGs and updated README.md metrics.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
