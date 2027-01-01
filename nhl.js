// NHL player prop parlays, built on Lux's rules (Nov 28, 2026):
// - Legs: anytime goal (core), 1+ point (safer), shots on goal X+ rungs, 2+ points (hot
//   power-play forwards only), 2+ goals (moonshot only, estimated price, all conditions met).
// - Goals: shots first (3+ a game over the last 5, 3.5+ strong), top-6/PP minutes, goals in the
//   last 5, opponent allowing lots of goals, back-to-backs, game total.
// - Tickets: Survivor 5-6 legs one per game (+2700..+4500); Moonshot 7-8 legs, max 2 per game,
//   at most one 2+ goals leg (+6000..+7500); and a goal-scorer list with 2+ goal spots.
// - Never: the same player's goal + point (or goal + 2+ goals) on one ticket; 3+ legs per game.
// Prices: FanDuel via PropLine (propline.js). FanDuel posts no 2+ goals price, so that one is
// estimated from his anytime-goal price and always marked "check FanDuel".
// Shares globals from the other scripts (state, sheet, slip, $, SITE, getJSON, ymd, loadRoster,
// loadGameLog, getPlayerLines, pool, decimal, american, money, persist, plUrl, GAME_WX).

const NHL_RULES = {
  shots: 3, strongShots: 3.5, fwdToi: 17, oppGa: 3.2, twoGoalGa: 3.4,
  twoGoalMaxAgs: 110, twoGoalShots: 4, maxAgs: 320,
  survivor: { min: 5, max: 6, lo: 28, hi: 46 }, moon: { min: 7, max: 8, lo: 61, hi: 76 },
};
const NHL_KIND = { ags: "Anytime goal", two: "2+ goals", pt1: "1+ point", pt2: "2+ points", sog: "SOG" };

const sum = (rows, f) => rows.reduce((t, r) => t + f(r.stats), 0);
const mean = (rows, f) => (rows.length ? sum(rows, f) / rows.length : 0);
const priceOf = (l, thr) => (!l ? null : l.line === thr - 0.5 ? l.over : l.alts?.[thr - 0.5]?.over ?? null);
const fmtOdds = (o) => (o > 0 ? `+${o}` : `${o}`);

// Goals each team is expected to score: game total split by the moneyline (FanDuel via PropLine,
// ESPN's line if FanDuel's isn't up). A -190 favorite in a 6.5 total is about 3.6; a +160 dog in
// a 5.5 total about 2.4. Lux: 3.5+ strong boost, 3.3+ small boost, 2.5-2.69 penalty (elite
// signals only), under 2.5 left out of auto builds; 2+ goals needs 3.3+.
async function nhlImplied(g) {
  const evs = await plSlate("nhl").catch(() => null);
  const ev = evs?.find((e) => teamMatches(e.home, g.home) && teamMatches(e.away, g.away));
  const gl = ev?.gameLines?.fanduel || ev?.gameLines?.draftkings;
  const mlOf = (team) => gl && Object.entries(gl.ml).find(([n]) => teamMatches(n, team))?.[1];
  let total = gl?.total;
  let mh = mlOf(g.home);
  let ma = mlOf(g.away);
  let src = "FanDuel";
  if (!total || mh == null || ma == null) {
    total = parseFloat(g.odds?.total);
    mh = parseInt(g.odds?.mlHome, 10);
    ma = parseInt(g.odds?.mlAway, 10);
    src = "ESPN";
  }
  if (!Number.isFinite(total) || !Number.isFinite(mh) || !Number.isFinite(ma)) return null;
  const ph = 1 / decimal(mh);
  const pa = 1 / decimal(ma);
  const pHome = ph / (ph + pa); // no-vig win chance
  const home = total * (0.5 + (pHome - 0.5) * 0.45);
  return { home, away: total - home, total, src };
}

// Teams that played yesterday (back-to-back tonight).
async function playedYesterday() {
  const d = new Date(state.date);
  d.setDate(d.getDate() - 1);
  const board = await getJSON(`${SITE}hockey/nhl/scoreboard?dates=${ymd(d)}`).catch(() => ({ events: [] }));
  return new Set((board.events || []).flatMap((ev) => ev.competitions[0].competitors.map((c) => c.team.id)));
}

// Every NHL leg worth a look for one player.
async function nhlScorePlayer(g, p, ctx) {
  if (/out|injured reserve|ir\b/i.test(p.injury || "")) return [];
  // His own team has its backup in net: Artis doesn't bet that team at all (Dec 18).
  if (goalieWarn(ctx.goalies?.[g.id]?.[p.side])) return [];
  const lines = await getPlayerLines(g, p.name, p.id).catch(() => null);
  const ags = lines?.anytimeGoal?.over;
  // Only real scorers: FanDuel prices his goal at +320 or shorter, or he has a points line.
  if (!lines || !((ags != null && ags <= NHL_RULES.maxAgs) || priceOf(lines.points, 1) != null)) return [];
  const { rows } = await loadGameLog(p.id).catch(() => ({ rows: [] }));
  if (rows.length < 5) return [];
  const team = g[p.side];
  const opp = g[p.side === "home" ? "away" : "home"];
  const l5 = rows.slice(0, 5);
  const l10 = rows.slice(0, 10);
  const shots5 = mean(l5, (s) => s.shotsTotal || 0);
  const shotsAll = mean(rows, (s) => s.shotsTotal || 0);
  const toi5 = mean(l5, (s) => s.timeOnIcePerGame || 0);
  const goals5 = l5.filter((r) => r.stats.goals >= 1).length;
  const goalGames = rows.filter((r) => r.stats.goals >= 1).length;
  const ppp10 = sum(l10, (s) => s.ppp || 0);
  const isD = p.pos === "D";
  const pp1 = ppp10 >= 3; // proxy: 3+ power-play points in his last 10 = on the top unit
  const oppGa = ctx.ga[opp.id] ?? ctx.avgGa;
  // Back-to-backs only matter when one side is rested and the other isn't.
  const b2bMe = !!rows[0] && g.date - rows[0].date < 36 * 3600 * 1000;
  const b2bOpp = ctx.yesterday.has(opp.id);
  const tiredMe = b2bMe && !b2bOpp;
  const tiredOpp = b2bOpp && !b2bMe;
  const imp = ctx.implied[g.id];
  const total = imp?.total || parseFloat(g.odds?.total) || null;
  const teamGoals = imp ? imp[p.side] : null;
  // Backup goalie in the other net: his team is the one to bet (Artis, Dec 18).
  const oppG = ctx.goalies?.[g.id]?.[p.side === "home" ? "away" : "home"];
  const vsBackup = !!(oppG && (oppG.backup || oppG.likely));
  const tgBoost = (teamGoals == null ? 0 : teamGoals >= 3.5 ? 0.06 : teamGoals >= 3.3 ? 0.03 : teamGoals < 2.7 ? -0.05 : 0) + (vsBackup ? 0.05 : 0);

  // Expected goals tonight: his shots (last 5 weighted) x his shooting %, nudged for the matchup.
  const shPct = Math.min(0.2, Math.max(0.05, sum(rows, (s) => s.goals || 0) / Math.max(1, sum(rows, (s) => s.shotsTotal || 0))));
  let lam = (0.65 * shots5 + 0.35 * shotsAll) * shPct;
  lam *= Math.min(1.15, Math.max(0.85, oppGa / ctx.avgGa));
  if (tiredOpp) lam *= 1.05;
  if (tiredMe) lam *= 0.95;
  if (total) lam *= Math.min(1.08, Math.max(0.94, total / 6.2));
  if (vsBackup) lam *= GOALIE_RULES.boost;

  const signals = [
    `${shots5.toFixed(1)} shots/g last 5`,
    `goal in ${goals5}/5`,
    toi5 ? `${toi5.toFixed(1)} min` : "",
    pp1 ? "PP1" : "",
    oppGa >= NHL_RULES.oppGa ? `${opp.abbr} allows ${oppGa.toFixed(1)}/g` : "",
    tiredOpp ? `${opp.abbr} tired (back-to-back), his team rested` : "",
    tiredMe ? "his team on a back-to-back" : "",
    total ? `O/U ${total}${total >= 6.5 ? " 🔥 high total" : total <= 5.5 ? " (low total)" : ""}` : "",
    vsBackup ? `🥅 vs ${oppG.backup ? `backup ${oppG.name}${oppG.svPct != null ? ` (${svFmt(oppG.svPct)})` : ""}` : "likely backup (back-to-back)"}` : "",
    teamGoals != null ? `${team.abbr} expected ${teamGoals.toFixed(1)} goals${teamGoals >= 3.3 ? " ⬆" : teamGoals < 2.7 ? " ⬇" : ""}` : "",
  ].filter(Boolean).join(" · ");

  const base = {
    player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
    away: g.away.abbr, home: g.home.abbr, league: state.league, side: "over", nhl: true, smart: true, on: true,
    l5Rate: goals5 / 5, est: Math.round(lam * 100) / 100, signals, pp1, shots5, teamGoals, tgBoost,
  };
  const out = [];
  const add = (kind, o) => {
    const dec = decimal(o.odds);
    if (!dec) return;
    out.push({ ...base, kind, stat: NHL_KIND[kind], dec, value: o.prob - 1 / dec, ...o,
      id: `${g.id}|${p.name}|${NHL_KIND[kind]}|nhl` });
  };

  // Anytime goal: shots first, real minutes, scoring lately; D-men only on PP1 with 3+ shots.
  const fwdOk = isD ? pp1 && shots5 >= NHL_RULES.shots : toi5 >= NHL_RULES.fwdToi || pp1;
  // Team expected to score under 2.5: no goal picks; 2.5-2.69: only with elite shots, PP1 and a soft goalie/opponent.
  const teamOk = teamGoals == null || teamGoals >= 2.7
    || (teamGoals >= 2.5 && shots5 >= NHL_RULES.strongShots && pp1 && (oppGa >= NHL_RULES.oppGa || tiredOpp || vsBackup));
  if (ags != null && teamOk && fwdOk && shots5 >= NHL_RULES.shots && (goals5 >= 2 || shots5 >= NHL_RULES.strongShots)) {
    const prob = 1 - Math.exp(-lam);
    add("ags", { odds: fmtOdds(ags), prob, statKey: "anytimeGoal", gradeKey: "goals", line: 0.5, yes: true, source: "FanDuel",
      l5: `${goals5}/5`, season: `${goalGames}/${rows.length}`, l5Hits: goals5, l5n: 5, allHits: goalGames, n: rows.length,
      strong: shots5 >= NHL_RULES.strongShots && goals5 >= 3 });

    // 2+ goals: every condition at once, or it stays an anytime goal.
    const two = ags <= NHL_RULES.twoGoalMaxAgs && goals5 >= 3 && shots5 >= NHL_RULES.twoGoalShots && pp1
      && (oppGa >= NHL_RULES.twoGoalGa || tiredOpp || vsBackup) && (!total || total >= 6.5) && teamGoals != null && teamGoals >= 3.3;
    if (two) {
      const pBook = (1 / decimal(ags)) / 1.07; // FanDuel's fair chance he scores
      const lb = -Math.log(1 - Math.min(0.9, pBook));
      const p2book = 1 - Math.exp(-lb) * (1 + lb);
      const est = american(1 / Math.min(0.9, p2book * 1.12)); // long shots carry more hold
      add("two", { odds: est, prob: 1 - Math.exp(-lam) * (1 + lam), statKey: "twoGoals", gradeKey: "goals", line: 1.5, thr: 2, yes: true,
        source: "estimated", l5: `${l5.filter((r) => r.stats.goals >= 2).length}/5 two-goal`, season: `${rows.filter((r) => r.stats.goals >= 2).length}/${rows.length}`,
        l5Hits: l5.filter((r) => r.stats.goals >= 2).length, l5n: 5, allHits: rows.filter((r) => r.stats.goals >= 2).length, n: rows.length });
    }
  }

  // Points: 1+ for scorers who keep getting on the sheet; 2+ only for hot PP1 forwards.
  for (const thr of [1, 2]) {
    const price = priceOf(lines.points, thr);
    if (price == null) continue;
    const hit10 = l10.filter((r) => r.stats.points >= thr).length;
    const hit5 = l5.filter((r) => r.stats.points >= thr).length;
    const ok = thr === 1 ? hit10 >= 7 && hit5 >= 3 : !isD && pp1 && hit10 >= 3 && hit5 >= 2;
    if (!ok) continue;
    add(thr === 1 ? "pt1" : "pt2", { odds: fmtOdds(price), prob: Math.min(0.9, (0.6 * hit5) / 5 + (0.4 * hit10) / 10),
      statKey: "points", gradeKey: "points", line: thr - 0.5, thr, source: "FanDuel",
      l5: `${hit5}/5`, season: `${rows.filter((r) => r.stats.points >= thr).length}/${rows.length}`,
      l5Hits: hit5, l5n: 5, l10Hits: hit10, l10n: l10.length, allHits: rows.filter((r) => r.stats.points >= thr).length, n: rows.length });
  }

  // Christmas Challenge (-500 legs): only top-6 / top-pair minutes, and shots must average 2+ more
  // than the rung, so one quiet shift or an early exit doesn't sink a whole run.
  if (toi5 >= 16) {
    for (const key of ["shotsTotal", "points"]) {
      if (lines[key]) xmasCollect({ g, p, team, opp, key, statKey: key, l: lines[key], rows, minAvgOver: key === "shotsTotal" ? 2 : 0 });
    }
  }

  // Shots on goal: the highest rung (2+ to 5+) he cleared in 8 of 10 and 4 of 5, priced -500..-110.
  let best = null;
  for (const thr of [2, 3, 4, 5]) {
    const price = priceOf(lines.shotsTotal, thr);
    const dec = decimal(price);
    if (price == null || dec < 1.2 || dec > 1.9) continue;
    const hit10 = l10.filter((r) => r.stats.shotsTotal >= thr).length;
    const hit5 = l5.filter((r) => r.stats.shotsTotal >= thr).length;
    if (hit10 >= Math.ceil(l10.length * 0.8) && hit5 >= 4) best = { thr, price, hit10, hit5 };
  }
  if (best) {
    add("sog", { odds: fmtOdds(best.price), prob: Math.min(0.95, (0.6 * best.hit5) / 5 + (0.4 * best.hit10) / l10.length),
      statKey: "shotsTotal", gradeKey: "shotsTotal", line: best.thr - 0.5, thr: best.thr, source: "FanDuel",
      l5: `${best.hit5}/5`, season: `${rows.filter((r) => r.stats.shotsTotal >= best.thr).length}/${rows.length}`,
      l5Hits: best.hit5, l5n: 5, l10Hits: best.hit10, l10n: l10.length, allHits: rows.filter((r) => r.stats.shotsTotal >= best.thr).length, n: rows.length });
  }
  return out;
}

async function hockeyCandidates(progress) {
  const games = state.games.filter((g) => g.state === "pre");
  if (!games.length) throw new Error("No upcoming games on this day.");
  if (!plUrl()) throw new Error("NHL props need the PropLine Worker link in ⚙️ Settings.");
  const ranks = state.ranks[state.league] || {};
  const ga = Object.fromEntries(Object.entries(ranks).map(([id, r]) => [id, r.papg]));
  const gas = Object.values(ga).filter(Number.isFinite);
  const ctx = { ga, avgGa: gas.length ? gas.reduce((a, b) => a + b, 0) / gas.length : 3, yesterday: await playedYesterday() };
  ctx.implied = {};
  for (const g of games) ctx.implied[g.id] = await nhlImplied(g).catch(() => null);
  progress("Checking starting goalies…");
  ctx.goalies = {};
  for (const g of games) ctx.goalies[g.id] = await goalieWatch(g, ctx.yesterday).catch(() => null);
  sheet.nhlGoalies = { games, watch: ctx.goalies };
  progress(`Loading rosters for ${games.length} games…`);
  const jobs = [];
  for (const g of games) {
    const summary = await getJSON(`${SITE}hockey/nhl/summary?event=${g.id}`).catch(() => ({}));
    const injuries = {};
    for (const t of summary.injuries || []) for (const i of t.injuries || []) if (i.athlete?.id) injuries[i.athlete.id] = i.status;
    for (const side of ["away", "home"]) {
      const roster = await loadRoster(g[side].id).catch(() => []);
      roster.forEach((p) => jobs.push({ g, p: { ...p, side, injury: injuries[p.id] } }));
    }
  }
  let done = 0;
  const res = await pool(jobs, 8, async ({ g, p }) => {
    const legs = await nhlScorePlayer(g, p, ctx);
    if (++done % 10 === 0) progress(`Checking skaters… ${done}/${jobs.length}`);
    return legs;
  });
  return res.flat().filter(Boolean).sort((a, b) => nhlScore(b) - nhlScore(a));
}

// Goals lead; safer legs score on hit rate.
const NHL_BONUS = { ags: 0.25, two: -0.2, pt1: 0.05, pt2: 0, sog: 0 };
const nhlScore = (c) => c.prob + c.value + NHL_BONUS[c.kind] + (c.strong ? 0.05 : 0)
  + (c.kind === "ags" || c.kind === "two" ? c.tgBoost || 0 : (c.tgBoost || 0) / 2);

// Two legs from the same player only when they're different bets (never goal + point, goal + 2+ goals).
function nhlPlayerOk(legs, c) {
  const mine = legs.filter((l) => l.player === c.player);
  if (!mine.length) return true;
  if (mine.length >= 2) return false;
  const pair = new Set([mine[0].kind, c.kind]);
  return pair.has("sog") && !pair.has("two");
}

// Fill one ticket from a plan of leg kinds, never past the payout range, then top it up with
// safer legs (1+ point, shots) until it has enough legs and reaches the range.
const SAFE = new Set(["pt1", "sog"]);
function fillTicket(cands, used, R, plan, perGame) {
  const legs = [];
  let dec = 1;
  const fits = (c, kinds) => kinds.has(c.kind) && !used.has(c.id) && !legs.includes(c)
    && legs.filter((l) => l.gameId === c.gameId).length < perGame && nhlPlayerOk(legs, c)
    && dec * c.dec * 1.3 ** Math.max(0, R.min - legs.length - 1) <= R.hi * 1.1; // leave room for the legs still to come
  for (const kind of plan) {
    if (legs.length >= R.max) break;
    const pick = cands.find((c) => fits(c, new Set([kind]))) || (kind !== "two" && cands.find((c) => fits(c, SAFE)));
    if (pick) { legs.push(pick); dec *= pick.dec; }
  }
  while (legs.length < R.max && (legs.length < R.min || dec < R.lo)) {
    const pick = cands.find((c) => fits(c, SAFE)) || cands.find((c) => fits(c, new Set(["ags", "pt2"])));
    if (!pick) break;
    legs.push(pick);
    dec *= pick.dec;
  }
  return { legs, dec };
}

// Survivor: one leg per game, anytime goals mixed with safer legs, about +2700 to +4500.
function nhlSurvivor(cands, count = 3) {
  const R = NHL_RULES.survivor;
  const used = new Set();
  const tickets = [];
  const pool = cands.filter((c) => c.kind !== "two" && c.kind !== "pt2" && (c.kind !== "ags" || c.dec <= 3.6) && c.dec >= 1.2);
  for (let t = 0; t < count; t++) {
    const { legs, dec } = fillTicket(pool, used, R, ["ags", "pt1", "ags", "sog", "pt1"], 1);
    if (legs.length < R.min) break;
    legs.forEach((c) => used.add(c.id));
    tickets.push({ name: `Survivor #${tickets.length + 1}`, legs, dec });
  }
  return tickets;
}

// Moonshot: 7-8 legs, up to 2 per game (both teams OK), at most one 2+ goals leg, about +6000 to +7500.
function nhlMoonshot(cands, count = 3) {
  const R = NHL_RULES.moon;
  const used = new Set();
  const tickets = [];
  const pool = cands.filter((c) => (c.kind !== "ags" || c.dec <= 4.5) && c.dec >= 1.2); // skip -500+ near-locks
  for (let t = 0; t < count; t++) {
    const { legs, dec } = fillTicket(pool, used, R, ["two", "ags", "ags", "ags", "pt2", "pt1", "sog", "pt1"], 2);
    if (legs.length < R.min) break;
    legs.forEach((c) => used.add(c.id));
    tickets.push({ name: `Moonshot #${tickets.length + 1}`, legs, dec });
  }
  return tickets;
}

function nhlLeg(c) {
  const est = c.source === "estimated";
  const label = c.kind === "sog" ? `${c.thr}+ shots on goal` : c.stat;
  return `<div class="alt-leg"><b>${c.player}</b> <span class="muted">(${c.team} vs ${c.opp})</span> ${label}
    <span class="leg-odds">${est ? "~" : ""}${c.odds}</span>
    <small class="muted"><br>${c.signals}${est ? " · <b>estimated price, check FanDuel</b>" : ""}</small></div>`;
}

function renderHockey(header, cands, mode) {
  const ticketHtml = (t, i) => `
    <div class="auto">
      <div class="auto-head"><b>${t.name} · ${t.legs.length} legs</b><span class="muted">~${american(t.dec)} · ${money(slip.stake)} → ~${money(slip.stake * t.dec)}</span></div>
      ${t.legs.map(nhlLeg).join("")}
      <button class="btn primary" data-nhl-use="${i}">Add to slip</button>
    </div>`;
  let body;
  if (mode === "nhlgoals") {
    const goals = cands.filter((c) => c.kind === "ags").slice(0, 15);
    const twos = cands.filter((c) => c.kind === "two");
    sheet.nhlTickets = [{ name: "Goal scorers", legs: goals.slice(0, 6), dec: goals.slice(0, 6).reduce((d, c) => d * c.dec, 1) }];
    body = `<p class="note">Anytime goal picks: 3+ shots a game over his last 5 (3.5+ strong), real minutes or the top power play, and scoring lately. Ranked by his expected goals tonight vs FanDuel's price, boosted when his team is expected to score 3.3+ (⬆) and marked down under 2.7 (⬇); teams expected under 2.5 are left out.</p>
      ${goals.length ? `<div class="auto"><div class="auto-head"><b>Top goal scorers</b></div>${goals.map(nhlLeg).join("")}
        <button class="btn primary" data-nhl-use="0">Add top 6 to slip</button></div>` : `<p class="status">No goal-scorer picks yet. FanDuel posts NHL props a few hours before puck drop.</p>`}
      <h3 class="pick-title">2+ goal spots</h3>
      ${twos.length ? twos.map(nhlLeg).join("") : `<p class="note">No 2+ goal spot tonight. It needs all of these: FanDuel's anytime goal at +110 or shorter, a goal in 3 of his last 5, 4+ shots a game, the top power play, an opponent allowing 3.4+ goals a game (or on a back-to-back), a 6.5+ total, and his team expected to score 3.3+ goals.</p>`}`;
  } else {
    const tickets = mode === "nhlmoon" ? nhlMoonshot(cands) : nhlSurvivor(cands);
    sheet.nhlTickets = tickets;
    body = `<p class="note">${mode === "nhlmoon"
      ? "7-8 legs, up to 2 per game (both teams OK), with at most one 2+ goals leg. Aims for about +6000 to +7500 on straight math."
      : "5-6 legs, one per game: anytime goals mixed with safer 1+ point and shots-on-goal legs. Aims for about +2700 to +4500 on straight math."}
      Never the same player's goal and point on one ticket. Same-game legs get repriced by FanDuel; ~ = estimated price.</p>
      ${tickets.length ? tickets.map(ticketHtml).join("") : `<p class="status">Not enough NHL picks on this slate yet. FanDuel posts props a few hours before puck drop.</p>`}`;
  }
  const gw = sheet.nhlGoalies;
  $("sheet-body").innerHTML = `${header}${gw ? goalieAlertHtml(gw.games, gw.watch) : ""}${body}`;
}

$("sheet-body").addEventListener("click", (e) => {
  const b = e.target.closest("[data-nhl-use]");
  if (!b || !sheet.nhlTickets) return;
  const t = sheet.nhlTickets[+b.dataset.nhlUse];
  for (const c of t?.legs || []) {
    if (slip.legs.some((x) => x.id === c.id)) continue;
    const { id, player, playerId, team, opp, gameId, date, gradeKey, statKey, source, league, side, line, odds, l5, season, thr, yes } = c;
    const stat = c.kind === "sog" ? "SOG" : c.kind === "pt1" || c.kind === "pt2" ? "PTS" : c.stat;
    slip.legs.push({ id, player, playerId, team, opp, gameId, date, stat, gradeKey, statKey, source, league, side, line, odds, est: null,
      l5, season, thr: c.kind === "ags" ? undefined : thr, yes: c.kind === "ags" || c.kind === "two", group: `NHL ${t.name}`, on: true });
  }
  persist();
  b.textContent = "Added ✓";
  b.classList.remove("primary");
});
