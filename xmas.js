// 🎄 Christmas Challenge: start with $50, win one bet a day at about -500 until Christmas
// (25 straight wins from Dec 1 turns $50 into about $4,770). This tab shows the day's top 5
// picks across every sport in the app (not 5 per sport): FanDuel-priced X+ rungs around -350 to
// -700 that the player cleared in 9+ of his last 10, all of his last 5 and most of the season.
// Tracker: tap a pick to bet it, then Won/Lost; a loss starts the run over at $50.
// Shares globals from the other scripts (state, sheet, $, LEAGUES, ymd, leagueCandidates,
// loadGameLog, altLadder, decimal, money, openSheet, PROP_LABEL, sportOf).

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
  const seen = new Set();
  return all.filter((c) => new Date(c.date) > new Date())
    .sort((a, b) => b.score - a.score)
    .filter((c) => !seen.has(c.player) && seen.add(c.player))
    .slice(0, XMAS.top);
}

function xmasLegText(c) {
  return `${c.player} ${c.thr}+ ${c.stat}`;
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
      <small>last 10: ${c.h10}/10 · last 5: ${c.l5}/${c.l5n} · season ${c.all}/${c.n} · ${c.source}</small></div>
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
      <p class="note">FanDuel-priced X+ lines around -350 to -700 that the player cleared in 9+ of his last 10 games, all of his last 5 and 85%+ of the season. Pick one and bet your whole bank on it.</p>
      ${picks?.length ? picks.map(pick).join("") : `<p class="status">No picks safe enough yet today. Props post a few hours before games; check back closer to tip-off.</p>`}`}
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
    const c = sheet.xmasPicks?.[+t.dataset.xmasBet];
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
