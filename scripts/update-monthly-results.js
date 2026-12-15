const fs = require("fs");

const CLUB_ID = "2371793";
const DATA_FILE = "monthly-results.json";

function formatSeconds(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function getTargetMonth() {
  if (process.env.TARGET_MONTH && /^\d{4}-\d{2}$/.test(process.env.TARGET_MONTH.trim())) {
    return process.env.TARGET_MONTH.trim();
  }
  const now = new Date();
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(yyyyMm) {
  const [y, m] = yyyyMm.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

async function run() {
  const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));

  // Use manual workflow override if provided, otherwise fall back to monthly-results.json
  const activeUrl = (process.env.OVERRIDE_SEGMENT_URL || "").trim() || data.currentSegmentUrl || "";
  const activeName = (process.env.OVERRIDE_SEGMENT_NAME || "").trim() || data.currentSegmentName;

  const segMatch = activeUrl.match(/segments\/(\d+)/);
  if (!segMatch) throw new Error("No valid segment ID found in URL");
  const segmentId = Number(segMatch[1]);

  // 1. Exchange refresh token for a fresh short-lived access token
  const tokenRes = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      refresh_token: process.env.STRAVA_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) throw new Error("Failed to refresh Strava token");
  const headers = { Authorization: `Bearer ${tokenData.access_token}` };

  // 2. Pull recent club activities & check matching segment efforts in target month
  const targetYm = getTargetMonth();
  const monthLabel = formatMonthLabel(targetYm);
  const bestByAthlete = new Map();

  const clubActsRes = await fetch(
    `https://www.strava.com/api/v3/clubs/${CLUB_ID}/activities?per_page=200`,
    { headers }
  );
  const clubActs = await clubActsRes.json();

  for (const act of Array.isArray(clubActs) ? clubActs : []) {
    if (!act.id) continue;
    const detailRes = await fetch(
      `https://www.strava.com/api/v3/activities/${act.id}?include_all_efforts=true`,
      { headers }
    );
    if (!detailRes.ok) continue;
    const detail = await detailRes.json();

    const actYm = (detail.start_date_local || "").slice(0, 7);
    if (actYm !== targetYm) continue;

    const riderName = `${detail.athlete?.firstname || ""} ${detail.athlete?.lastname || ""}`.trim();
    for (const effort of detail.segment_efforts || []) {
      if (effort.segment?.id === segmentId) {
        const prevBest = bestByAthlete.get(riderName);
        if (!prevBest || effort.elapsed_time < prevBest.seconds) {
          bestByAthlete.set(riderName, {
            name: riderName,
            seconds: effort.elapsed_time,
            time: formatSeconds(effort.elapsed_time),
          });
        }
      }
    }
  }

  const results = [...bestByAthlete.values()]
    .sort((a, b) => a.seconds - b.seconds)
    .slice(0, 10)
    .map(({ name, time }) => ({ name, time }));

  // Replace existing entry for that month or prepend new one (leaves currentSegmentUrl untouched!)
  data.months = (data.months || []).filter(m => m.month !== monthLabel);
  data.months.unshift({
    month: monthLabel,
    segment: activeName || `Segment #${segmentId}`,
    results,
  });

  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2) + "\n");
  console.log(`Logged ${results.length} riders for ${monthLabel} (${activeName || segmentId})`);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
