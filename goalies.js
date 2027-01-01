// Backup goalie watch (Dec 18, 2026): Artis lost a Christmas Challenge pick because the other
// team started its backup goalie and the app never noticed. Rule from Artis: when a team starts
// its backup, don't bet that team; if anything, bet the other team to go over.
// - Who starts: ESPN's NHL scoreboard posts a "probable starting goalie" per team with a status
//   (Expected, then Confirmed after the morning skate). parseGame stores it on g.away/g.home.goalie.
// - Starter vs backup: every goalie on the team's roster, his starts this season and in the
//   team's last 8 games (ESPN gamelog "gameStarted"). Tonight's goalie is the backup when he isn't
//   the team's starts leader and hasn't started half of the last 8 (so a real 1A/1B split or a
//   new No. 1 after an injury doesn't get flagged).
// - No goalie posted yet: the 2nd night of a back-to-back is when backups usually play, so the
//   team is flagged "backup likely" until ESPN posts one.
// Used by the board (game cards), NHL auto parlays (nhl.js) and the Christmas Challenge (xmas.js).

const GOALIE_RULES = { recent: 8, recentShare: 0.5, leadShare: 0.6, boost: 1.1 };
const goalieTeams = {};
const goalieWatchCache = {};

// Probable starting goalie from a scoreboard competitor (hockey only).
function probableGoalie(c) {
  const p = (c.probables || []).find((x) => x.name === "probableStartingGoalie" || x.abbreviation === "SG");
  const a = p?.athlete;
  if (!a?.id) return null;
  const st = p.status?.name || p.status?.abbreviation || "";
  return { id: String(a.id), name: a.displayName || a.fullName || "", short: a.shortName || a.displayName || "", status: st, confirmed: /confirm/i.test(st) };
}

// Every goalie on a team with his starts this season, newest first.
async function teamGoalies(teamId) {
  goalieTeams[teamId] ||= (async () => {
    const data = await getJSON(`${SITE}hockey/nhl/teams/${teamId}/roster`);
    const groups = data.athletes || [];
    const goalies = groups[0]?.items
      ? groups.filter((g) => /goal/i.test(g.position || "")).flatMap((g) => g.items)
      : groups.filter((p) => p.position?.abbreviation === "G");
    return Promise.all(goalies.map(async (p) => {
      const { rows } = await loadGameLog(p.id, "nhl").catch(() => ({ rows: [] }));
      const started = rows.filter((r) => (r.stats.gameStarted ?? 1) >= 1);
      const sa = started.reduce((t, r) => t + (r.stats.shotsAgainst || 0), 0);
      const sv = started.reduce((t, r) => t + (r.stats.saves || 0), 0);
      return { id: String(p.id), name: p.displayName, short: p.shortName || p.displayName, starts: started.length,
        dates: started.map((r) => +new Date(r.date)), svPct: sa ? sv / sa : null };
    }));
  })().catch(() => { delete goalieTeams[teamId]; return []; });
  return goalieTeams[teamId];
}

const svFmt = (x) => (x == null ? "" : x.toFixed(3).replace(/^0/, ""));

// One team's goalie tonight: { name, status, confirmed, backup, likely, starter, note }
async function goalieSide(g, side, yesterday) {
  const t = g[side];
  const pg = t.goalie;
  const goalies = await teamGoalies(t.id);
  const leader = [...goalies].sort((a, b) => b.starts - a.starts)[0];
  const lastN = goalies.flatMap((x) => x.dates.map((d) => ({ d, id: x.id }))).sort((a, b) => b.d - a.d).slice(0, GOALIE_RULES.recent);
  if (!pg) {
    const b2b = yesterday?.has(t.id);
    return { team: t.abbr, name: "", status: "not posted", confirmed: false, backup: false, likely: !!b2b, starter: leader?.short || "",
      note: b2b ? `${t.abbr} goalie not posted, 2nd night of a back-to-back: backup likely` : "" };
  }
  const me = goalies.find((x) => x.id === pg.id);
  const share = lastN.length ? lastN.filter((x) => x.id === pg.id).length / lastN.length : 1;
  const backup = !!leader && leader.starts >= 3 && leader.id !== pg.id
    && (me?.starts || 0) < leader.starts * GOALIE_RULES.leadShare && share < GOALIE_RULES.recentShare;
  const sv = me?.svPct != null ? ` (${svFmt(me.svPct)})` : "";
  return {
    team: t.abbr, name: pg.short || pg.name, status: pg.status, confirmed: pg.confirmed, backup, likely: false,
    starter: leader?.short || "", svPct: me?.svPct ?? null, starts: me?.starts || 0, leaderStarts: leader?.starts || 0,
    note: backup ? `${t.abbr} starting backup ${pg.short || pg.name}${sv}, not ${leader.short} · ${pg.status || "expected"}` : "",
  };
}

// Both goalies for a game, cached per game (refreshes every 10 min so "Expected" can become "Confirmed").
async function goalieWatch(g, yesterday) {
  const hit = goalieWatchCache[g.id];
  const sig = `${g.away.goalie?.id || ""}|${g.home.goalie?.id || ""}`;
  if (hit && hit.sig === sig && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const [away, home] = await Promise.all([goalieSide(g, "away", yesterday), goalieSide(g, "home", yesterday)]);
  const data = { away, home };
  goalieWatchCache[g.id] = { sig, at: Date.now(), data };
  return data;
}

const goalieWarn = (w) => w && (w.backup || w.likely);

// Alert lines for a slate: who is in a backup, who to avoid, and the lean.
function goalieAlertHtml(games, watch) {
  const lines = [];
  for (const g of games) {
    const w = watch[g.id];
    if (!w) continue;
    for (const side of ["away", "home"]) {
      const me = w[side];
      if (!goalieWarn(me)) continue;
      const opp = g[side === "home" ? "away" : "home"];
      lines.push(`🥅 <b>${me.note}</b>. Don't bet ${me.team}. Lean: ${opp.abbr} team total over / ${opp.abbr} goal scorers.`);
    }
  }
  return lines.length ? `<div class="inj-banner goalie-alert">${lines.join("<br>")}</div>` : "";
}

// Board: goalie line under each NHL game card, with a backup warning.
async function goalieBadges(games) {
  const nhl = games.filter((g) => g.state === "pre" && (g.away.goalie || g.home.goalie || g.lg === "nhl"));
  if (!nhl.length) return;
  const yesterday = typeof playedYesterday === "function" ? await playedYesterday().catch(() => null) : null;
  for (const g of nhl) {
    const w = await goalieWatch(g, yesterday).catch(() => null);
    const el = document.getElementById(`gw-${g.id}`);
    if (!w || !el) continue;
    const one = (x) => (x.name ? `${x.team} ${x.name}${x.confirmed ? " ✓" : x.status ? ` (${x.status.toLowerCase()})` : ""}` : `${x.team} goalie TBD`);
    const warn = ["away", "home"].map((s) => w[s]).filter(goalieWarn)
      .map((x) => `<b class="goalie-bad">⚠️ ${x.backup ? `${x.team} backup in net` : `${x.team} backup likely (back-to-back)`}: don't bet ${x.team}</b>`).join("<br>");
    el.innerHTML = `🥅 ${one(w.away)} · ${one(w.home)}${warn ? `<br>${warn}` : ""}`;
  }
}
