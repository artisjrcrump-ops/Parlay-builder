// 🎄 Christmas Challenge: start with $50, win one bet a day at about -500 until Christmas
// (25 straight wins from Dec 1 turns $50 into about $4,770). This tab shows the day's top 5
// picks across every sport in the app (not 5 per sport): FanDuel-priced X+ rungs around -350 to
// -700 that the player cleared in 9+ of his last 10, all of his last 5 and most of the season.
// Tracker: tap a pick to bet it, then Won/Lost; a loss starts the run over at $50.
// Shares globals from the other scripts (state, sheet, $, LEAGUES, ymd, leagueCandidates,
// loadGameLog, altLadder, decimal, money, openSheet, PROP_LABEL, sportOf, PL_SPORT, plUrl, teamMatches,
// parseGame, loadRanks, getJSON, SITE, phi).

const XMAS = { start: 50, end: "2026-12-25", decMin: 1.14, decMax: 1.3, top: 5 };
const XMAS_POOL = {}; // "league.yyyymmdd" -> picks, filled while the slate is scored

const xmasKey = (league = state.league, d = state.date) => `${league}.${ymd(d)}`;

// Called from the scorers for each prop with a FanDuel ladder (autobuild.js, nhl.js).
function xmasCollect({ g, p, team, opp, key, statKey, l, rows, minAvgOver = 0 }) {
  if (!l || l.yes || p.injury || rows.length < 10 || g.state !== "pre") return;
  const last10 = rows.slice(0, 10);
  const ladder = altLadder({ rows, statKey, l, opp: opp.abbr, home: p.side === "home" });
  let best = null;
  for (const s of ladder) {
    if (s.source === "estimated" || !s.dec || s.dec < XMAS.decMin || s.dec > XMAS.decMax) continue;
    const h10 = last10.filter((r) => (r.stats[statKey] || 0) >= s.thr).length;
    if (h10 < 9 || s.l5 < s.l5n || s.all / s.n < 0.85) continue;
    if (minAvgOver && last10.reduce((t, r) => t + (r.stats[statKey] || 0), 0) / last10.length < s.thr + minAvgOver) continue;
    const score = h10 / 10 + 0.6 * (s.all / s.n) + 0.2 * (s.dec - 1);
    if (!best || score > best.score) best = { ...s, h10, score };
  }
  if (!best) return;
  const label = PROP_LABEL[key] || key;
  (XMAS_POOL[xmasKey()] ||= []).push({
    id: `${g.id}|${p.name}|${label}|xmas${best.thr}`, player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr,
    gameId: g.id, date: g.date.toISOString(), away: g.away.abbr, home: g.home.abbr, league: state.league,
    sport: LEAGUES[state.league].label, stat: label, statKey: key, gradeKey: statKey, side: "over",
    line: best.line, thr: best.thr, odds: best.odds, dec: best.dec, source: best.source,
    h10: best.h10, l5: best.l5, l5n: best.l5n, all: best.all, n: best.n, score: best.score,
  });
}

// Saved run: { bank, startDay, log: [{ date, text, odds, result, bank }], pending }
function xmasLoad() {
  try { return JSON.parse(localStorage.getItem("pb.xmas")) || null; } catch { return null; }
}
function xmasSave(run) {
  try { localStorage.setItem("pb.xmas", JSON.stringify(run)); } catch { /* storage blocked */ }
}
const xmasNew = () => ({ bank: XMAS.start, startDay: ymd(new Date()), log: [], pending: null });

function xmasDaysLeft() {
  const end = new Date(`${XMAS.end}T23:59:00`);
  return Math.max(0, Math.ceil((end - new Date()) / 86400000));
}

// --- Alternate spreads (e.g. Knicks +4.5 at -520) ---
// Each FanDuel alt-spread rung priced about -350 to -700 is checked three ways:
// 1) the market: FanDuel's main spread says how much the team should win or lose by;
// 2) the app's matchup: points scored/allowed per game for both teams (the board's ranks) + home edge;
// 3) the team's own results: how often it would have covered this number (last 10, last 5, season).
const XMAS_SPREAD = {
  home: { nba: 2.5, ncaab: 3, nfl: 1.5, ncaaf: 2.5, nhl: 0.2 },
  sd: { nba: 12, ncaab: 11, nfl: 13.5, ncaaf: 15.5, nhl: 2.2 },
  minProb: 0.85,
};
const xmasSched = {};

// Team's finished games this season, newest first: [{ margin, opp, date }]
async function xmasMargins(key, teamId) {
  const k = `${key}:${teamId}`;
  xmasSched[k] ||= getJSON(`${SITE}${LEAGUES[key].path}/teams/${teamId}/schedule`).then((s) => (s.events || [])
    .filter((e) => e.competitions?.[0]?.status?.type?.completed)
    .map((e) => {
      const cs = e.competitions[0].competitors;
      const me = cs.find((c) => c.team?.id === String(teamId));
      const them = cs.find((c) => c !== me);
      const sc = (c) => parseFloat(c?.score?.value ?? c?.score) || 0;
      return { margin: sc(me) - sc(them), opp: them?.team?.abbreviation, date: new Date(e.date) };
    })
    .sort((a, b) => b.date - a.date)).catch(() => []);
  return xmasSched[k];
}

async function xmasSpreads(key, progress) {
  const sport = PL_SPORT[key];
  if (!plUrl() || !sport) return [];
  progress(`Checking ${LEAGUES[key].label} alternate spreads…`);
  const board = await getJSON(`${SITE}${LEAGUES[key].path}/scoreboard?dates=${ymd(state.date)}${LEAGUES[key].query}`).catch(() => ({ events: [] }));
  const keep = state.league;
  state.league = key;
  const ranks = state.ranks[key] || await loadRanks(key).catch(() => ({}));
  const games = (board.events || []).map((ev) => parseGame(ev, ranks)).filter((g) => g.state === "pre");
  state.league = keep;
  if (!games.length) return [];
  const data = await fetch(`${plUrl()}/v1/sports/${sport}/odds?markets=spreads&bookmakers=fanduel`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const out = [];
  for (const ev of Array.isArray(data) ? data : []) {
    const g = games.find((x) => teamMatches(ev.home_team, x.home) && teamMatches(ev.away_team, x.away));
    const fd = ev.bookmakers?.find((b) => b.key === "fanduel");
    if (!g || !fd) continue;
    const rungs = fd.markets.filter((m) => !m.period && m.key === "spreads").flatMap((m) => m.outcomes.map((o) => ({ ...o, main: m.line_type === "main" })));
    for (const side of ["away", "home"]) {
      const team = g[side];
      const opp = g[side === "home" ? "away" : "home"];
      const mine = rungs.filter((o) => teamMatches(o.name, team));
      const main = mine.find((o) => o.main);
      if (!main) continue;
      // Expected margin for this team: 70% FanDuel's main spread, 30% the app's matchup numbers.
      const market = -parseFloat(main.point);
      const T = ranks[team.id];
      const O = ranks[opp.id];
      const model = T && O ? (T.ppg + O.papg) / 2 - (O.ppg + T.papg) / 2 + XMAS_SPREAD.home[key] * (side === "home" ? 1 : -1) : market;
      const center = 0.7 * market + 0.3 * model;
      const hist = await xmasMargins(key, team.id);
      if (hist.length < 5) continue;
      let best = null;
      for (const o of mine) {
        const point = parseFloat(o.point);
        const price = parseInt(o.price, 10);
        const dec = decimal(price);
        if (!dec || dec < XMAS.decMin || dec > XMAS.decMax) continue;
        const prob = phi((center + point) / XMAS_SPREAD.sd[key]);
        const last10 = hist.slice(0, 10);
        const h10 = last10.filter((x) => x.margin + point > 0).length;
        const l5 = hist.slice(0, 5).filter((x) => x.margin + point > 0).length;
        const all = hist.filter((x) => x.margin + point > 0).length;
        if (prob < XMAS_SPREAD.minProb || prob < 1 / dec || h10 < Math.ceil(last10.length * 0.8) || l5 < 4 || all / hist.length < 0.75) continue;
        const score = 0.5 * (h10 / last10.length) + 0.5 * prob + 0.6 * (all / hist.length) + 0.2 * (dec - 1);
        if (!best || score > best.score) {
          best = { point, price, dec, prob, h10, h10n: last10.length, l5, all, n: hist.length, score };
        }
      }
      if (!best) continue;
      const pt = best.point > 0 ? `+${best.point}` : `${best.point}`;
      out.push({
        id: `${g.id}|${team.abbr}|spread${pt}|xmas`, spread: true, player: team.name, team: team.abbr, opp: opp.abbr,
        gameId: g.id, date: g.date.toISOString(), away: g.away.abbr, home: g.home.abbr, league: key, sport: LEAGUES[key].label,
        stat: `${pt} (alt spread)`, odds: best.price > 0 ? `+${best.price}` : `${best.price}`, dec: best.dec, source: "FanDuel alt",
        h10: best.h10, h10n: best.h10n, l5: best.l5, l5n: 5, all: best.all, n: best.n, score: best.score, prob: best.prob,
        why: `FanDuel has them ${market >= 0 ? `-${market}` : `+${-market}`} · app's matchup says ${model >= 0 ? "win" : "lose"} by ${Math.abs(model).toFixed(1)} · ~${Math.round(best.prob * 100)}% to cover`,
      });
    }
  }
  return out;
}

// Today's top 5 across every sport in the app (all leagues, whatever chips are on).
async function xmasPicks(progress) {
  const all = [];
  for (const key of Object.keys(LEAGUES)) {
    try {
      progress(`Checking ${LEAGUES[key].label}…`);
      await leagueCandidates(key, progress);
      all.push(...(XMAS_POOL[xmasKey(key)] || []));
    } catch { /* that sport isn't available today */ }
  }
  const spreads = [];
  for (const key of Object.keys(LEAGUES)) spreads.push(...await xmasSpreads(key, progress).catch(() => []));
  const now = new Date();
  const seen = new Set();
  const picks = [...all, ...spreads].filter((c) => new Date(c.date) > now)
    .sort((a, b) => b.score - a.score)
    .filter((c) => !seen.has(c.gameId + c.player) && seen.add(c.gameId + c.player))
    .slice(0, XMAS.top);
  // Alt spreads also get their own short list, so the best ones always show.
  picks.spreads = spreads.filter((c) => new Date(c.date) > now).sort((a, b) => b.score - a.score).slice(0, 3);
  return picks;
}

function xmasLegText(c) {
  return c.spread ? `${c.player} ${c.stat.replace(" (alt spread)", "")}` : `${c.player} ${c.thr}+ ${c.stat}`;
}

function renderXmas(picks) {
  const run = xmasLoad() || xmasNew();
  const lastReset = run.log.map((x) => x.result).lastIndexOf("reset");
  const wins = run.log.slice(lastReset + 1).filter((x) => x.result === "won").length; // in a row since the last loss
  const left = xmasDaysLeft();
  const goal = run.bank * 1.2 ** left;
  const pick = (c, i) => `
    <div class="auto-leg">
      <div><b>${xmasLegText(c)}</b> <span class="muted">${c.sport} · ${c.away} @ ${c.home} · ${new Date(c.date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span><br>
      <small>${c.spread ? `alt spread · covers this in ${c.h10}/${c.h10n} last 10 · ${c.l5}/5 last 5 · ${c.all}/${c.n} season<br>${c.why}` : `last 10: ${c.h10}/10 · last 5: ${c.l5}/${c.l5n} · season ${c.all}/${c.n} · ${c.source}`}</small></div>
      <button class="pick hot-pick" data-xmas-bet="${i}">${c.odds}<br><small>Bet it</small></button>
    </div>`;
  const p = run.pending;
  $("sheet-body").innerHTML = `
    <div class="auto">
      <div class="auto-head"><b>Bank ${money(run.bank)}</b><span class="muted">${wins} win${wins === 1 ? "" : "s"} in a row · ${left} day${left === 1 ? "" : "s"} to Christmas</span></div>
      <small class="auto-why">Win every day at about -500 (each win is x1.2): ${money(run.bank)} → about ${money(goal)} on Christmas. One loss and it starts over at ${money(XMAS.start)}. Winning 25 straight at about 80% each is roughly 1 in 265, so only play money you're OK losing.</small>
      ${p ? `<div class="auto-leg"><div><b>Today: ${p.text}</b> <span class="leg-odds">${p.odds}</span><br><small>${money(run.bank)} → ${money(run.bank * decimal(p.odds))} if it hits</small></div></div>
        <div class="settings-actions"><button class="btn primary" data-xmas-result="won">✅ Won</button><button class="btn" data-xmas-result="lost">❌ Lost</button><button class="btn" data-xmas-result="cancel">Change pick</button></div>` : ""}
    </div>
    ${p ? "" : `<h3 class="pick-title">Today's top ${XMAS.top} (all sports)</h3>
      <p class="note">FanDuel alt lines around -350 to -700: player X+ lines he cleared in 9+ of his last 10 games, all of his last 5 and 85%+ of the season, and alternate spreads that the matchup and the team's results back up. Pick one and bet your whole bank on it.</p>
      ${picks?.length ? picks.map(pick).join("") : `<p class="status">No picks safe enough yet today. Props post a few hours before games; check back closer to tip-off.</p>`}
      ${picks?.spreads?.length ? `<h3 class="pick-title">Best alternate spreads</h3>
        <p class="note">FanDuel alt spreads around -500, checked against FanDuel's main spread, the app's matchup numbers (points scored and allowed, home court) and how often the team would have covered this number.</p>
        ${picks.spreads.map((c) => pick(c, `s${picks.spreads.indexOf(c)}`)).join("")}` : ""}`}
    ${run.log.length ? `<h3 class="pick-title">Run so far</h3>${run.log.slice().reverse().map((x) => `<div class="alt-leg">${{ won: "✅", lost: "❌", reset: "🔄" }[x.result]} ${x.date} · ${x.text} ${x.odds} <span class="muted">→ ${money(x.bank)}</span></div>`).join("")}` : ""}
    <div class="settings-actions"><button class="btn" data-xmas-reset>Start over at ${money(XMAS.start)}</button></div>`;
  sheet.xmasPicks = picks;
}

async function openXmas() {
  sheet.game = null;
  sheet.reopen = openXmas;
  $("sheet-back").hidden = true;
  $("sheet-title").textContent = "🎄 Christmas Challenge";
  openSheet();
  const run = xmasLoad();
  if (run?.pending) return renderXmas(sheet.xmasPicks || []);
  const status = (msg) => { $("sheet-body").innerHTML = `<p class="status">${msg}</p>`; };
  status("Finding today's safest picks in every sport…");
  const picks = await xmasPicks(status).catch(() => []);
  if ($("sheet-title").textContent === "🎄 Christmas Challenge") renderXmas(picks);
}

$("xmas").addEventListener("click", openXmas);

$("sheet-body").addEventListener("click", (e) => {
  const t = e.target.closest("[data-xmas-bet],[data-xmas-result],[data-xmas-reset]");
  if (!t) return;
  const run = xmasLoad() || xmasNew();
  if (t.dataset.xmasBet != null) {
    const i = t.dataset.xmasBet;
    const c = i.startsWith("s") ? sheet.xmasPicks?.spreads?.[+i.slice(1)] : sheet.xmasPicks?.[+i];
    if (!c) return;
    run.pending = { text: xmasLegText(c), odds: c.odds, date: ymd(new Date(c.date)), id: c.id };
  } else if (t.dataset.xmasResult) {
    const r = t.dataset.xmasResult;
    const p = run.pending;
    if (p && r === "won") {
      run.bank = Math.round(run.bank * decimal(p.odds) * 100) / 100;
      run.log.push({ date: p.date, text: p.text, odds: p.odds, result: "won", bank: run.bank });
    } else if (p && r === "lost") {
      run.log.push({ date: p.date, text: p.text, odds: p.odds, result: "lost", bank: 0 });
      run.bank = XMAS.start;
      run.log.push({ date: ymd(new Date()), text: "Started over", odds: "", result: "reset", bank: run.bank });
    }
    run.pending = null;
  } else if ("xmasReset" in t.dataset) {
    Object.assign(run, xmasNew());
  }
  xmasSave(run);
  if (run.pending || !sheet.xmasPicks) renderXmas(sheet.xmasPicks || []);
  else openXmas();
});
