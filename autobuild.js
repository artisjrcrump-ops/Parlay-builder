// Auto parlays: scores every FanDuel prop for the day's key players and builds
// 5 themed parlays that never share a pick.
// Shares globals from the other scripts (state, sheet, slip, LEAGUES, SITE, $, getJSON,
// loadGameLog, getPlayerLines, opponentFactor, avg, hits, decimal, american, money,
// ordinal, openSheet, persist, TARGET).

const MAX_LEGS = 10;
const MAX_PER_GAME = 2;
const MIN_LEGS = 6;

// Up to 2 legs per player when they make sense together: both overs, and stats that don't
// overlap (Points + Rebounds is fine; Points + PRA or Rush Yds + Rush+Rec Yds is not).
const STAT_PARTS = {
  pra: ["points", "totalRebounds", "assists"], pr: ["points", "totalRebounds"], pa: ["points", "assists"],
  ra: ["totalRebounds", "assists"], rushRec: ["rushingYards", "receivingYards"],
};
const statParts = (k) => STAT_PARTS[k] || [k];
function playerOk(legs, c) {
  const mine = legs.filter((l) => l.player === c.player);
  if (!mine.length) return true;
  if (mine.length >= 2) return false;
  const over = (l) => l.side === "over" || l.yes;
  const l = mine[0];
  return over(l) && over(c) && !statParts(l.statKey).some((x) => statParts(c.statKey).includes(x));
} // Artis likes 6+ legs to pick from, then drops the ones he doesn't want

// Legs allowed from one game: 2 normally, more when the slate is too small to reach MIN_LEGS.
const perGameCap = (cands) => Math.max(MAX_PER_GAME, Math.ceil(MIN_LEGS / Math.max(1, new Set(cands.map((c) => c.gameId)).size)));

// Try 1..count parlays and keep the split that gives the most parlays with MIN_LEGS+ legs
// (only those are shown). If none reach it, show the single biggest parlay.
function atLeastMin(build, count) {
  let best = null;
  for (let k = count; k >= 1; k--) {
    const out = build(k);
    const good = out.filter((p) => p.legs.length >= MIN_LEGS);
    if (!best || good.length > best.length) best = good;
    if (k === 1 && !best.length) return out;
  }
  return best;
}
// Artis wants overs: an under only makes the cut when it's clearly stronger, and ranks lower.
const UNDER_BAR = { prob: 0.65, value: 0.06, rank: 0.08 };
// At most one under in any parlay.
const underOk = (p, c) => c.side !== "under" || !p.legs.some((l) => l.side === "under");
const rank = (c) => c.prob + c.value - (c.side === "under" ? UNDER_BAR.rank : 0);
const ODDS_RANGE = [1.33, 3.2]; // roughly -300 to +220: skip near-locks and long shots

const THEMES = [
  { name: "Weak defense overs", why: "Overs against bottom-third defenses", fit: (c) => c.side === "over" && c.oppDefPct >= 2 / 3 },
  { name: "Hot hands", why: "Players who cleared this line in 4 or 5 of their last 5", fit: (c) => c.l5Rate >= 0.8 },
  { name: "Shootout games", why: "Overs in the highest-total games on the slate", fit: (c) => c.side === "over" && c.totalPct >= 0.5 },
  { name: "Soft matchup overs", why: "Overs where the opponent gives up the most to this position", fit: (c) => c.side === "over" && c.matchup === "soft matchup" },
  { name: "Best value", why: "Biggest gap between the app's estimate and FanDuel's line", fit: () => true, sort: (a, b) => b.edgeAbs - a.edgeAbs },
];

const PROP_LABEL = {
  points: "PTS", totalRebounds: "REB", assists: "AST", threes: "3PM", pra: "PRA",
  steals: "STL", blocks: "BLK", pr: "P+R", pa: "P+A", ra: "R+A", doubleDouble: "Double-double",
  passingYards: "Pass Yds", passingTouchdowns: "Pass TD", rushingYards: "Rush Yds",
  receptions: "Rec", receivingYards: "Rec Yds", anytimeTd: "Anytime TD", twoTd: "2+ TDs",
  passingAttempts: "Pass Att", completions: "Completions", interceptions: "INT", longReception: "Long Rec",
  rushRec: "Rush+Rec Yds", goals: "Goals", shotsTotal: "SOG", anytimeGoal: "Anytime goal",
};

// Big favorites: starters may sit late, so bench players get extra minutes on both sides.
const BLOWOUT_SPREAD = { nba: 10, ncaab: 14, nfl: 10, ncaaf: 17 };
function spreadSize(g) {
  const m = (g.odds?.spread || "").match(/-?\d+(\.\d+)?$/);
  return m ? Math.abs(parseFloat(m[0])) : 0;
}
const isBlowout = (g) => spreadSize(g) >= (BLOWOUT_SPREAD[state.league] || 99);

// Leaders and injuries for one game, from ESPN's game summary.
async function gamePlayers(g) {
  const lg = LEAGUES[state.league];
  const summary = await getJSON(`${SITE}${lg.path}/summary?event=${g.id}`);
  const injuries = {};
  for (const team of summary.injuries || []) {
    for (const inj of team.injuries || []) if (inj.athlete?.id) injuries[inj.athlete.id] = inj.status;
  }
  const players = new Map();
  for (const team of summary.leaders || []) {
    const side = team.team?.id === g.home.id ? "home" : "away";
    for (const cat of team.leaders || []) {
      for (const l of (cat.leaders || []).slice(0, 1)) {
        const a = l.athlete;
        if (a?.id && !players.has(a.id)) {
          players.set(a.id, { id: a.id, name: a.displayName, pos: a.position?.abbreviation, side, injury: injuries[a.id] });
        }
      }
    }
  }
  const out = [...players.values()];
  out.injuries = injuries;
  return out;
}

// Bench players for a projected blowout: everyone on the roster who isn't a game leader.
async function benchPlayers(g, leaders) {
  const ids = new Set(leaders.map((p) => p.id));
  const out = [];
  for (const side of ["away", "home"]) {
    const roster = await loadRoster(g[side].id).catch(() => []);
    roster.filter((p) => !ids.has(p.id)).slice(0, 15)
      .forEach((p) => out.push({ ...p, side, injury: leaders.injuries?.[p.id] }));
  }
  return out;
}

// How much a player plays: minutes in basketball, touches (targets + carries + passes) in football.
async function usage(p) {
  const { rows } = await loadGameLog(p.id).catch(() => ({ rows: [] }));
  const recent = rows.slice(0, 10);
  if (!recent.length) return 0;
  const avgOf = (k) => recent.reduce((t, r) => t + (parseFloat(r.stats[k]) || 0), 0) / recent.length;
  return sportOf(state.league) === "basketball"
    ? avgOf("minutes")
    : avgOf("receivingTargets") + avgOf("rushingAttempts") + avgOf("passingAttempts");
}

// Starters for one team: top 5 by minutes in basketball; QB1, RB1, WR1-3, TE1 by touches in football.
async function starterIds(players) {
  const u = await Promise.all(players.map(usage));
  const ranked = players.map((p, i) => ({ p, u: u[i] })).sort((a, b) => b.u - a.u);
  if (sportOf(state.league) === "basketball") return new Set(ranked.slice(0, 5).map((x) => x.p.id));
  const slots = { QB: 1, RB: 1, WR: 3, TE: 1 };
  const out = new Set();
  for (const { p } of ranked) if ((slots[p.pos] ?? 1) > 0) { out.add(p.id); slots[p.pos] = (slots[p.pos] ?? 1) - 1; }
  return out;
}

async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx]); } catch { out[idx] = null; }
    }
  });
  await Promise.all(workers);
  return out;
}

function stakeLabel() {
  return money(slip.stake);
}

// Receiving props only for real pass-catchers: more than 3 catches in a normal game (median of his last 10),
// so a guy who catches 1-2 balls doesn't sneak in on an "Over 0.5 Rec" or "Over 3.5 Rec Yds" line.
const MIN_CATCHES = 3;
const CATCH_PROPS = new Set(["receptions", "receivingYards", "longReception"]);
function isPassCatcher(rows) {
  const recs = rows.slice(0, 10).map((r) => parseFloat(r.stats.receptions) || 0).sort((a, b) => a - b);
  if (!recs.length) return false;
  const m = recs.length >> 1;
  const median = recs.length % 2 ? recs[m] : (recs[m - 1] + recs[m]) / 2;
  return median > MIN_CATCHES;
}

// Every qualifying Over/Under leg for one player in one game, scored.
// yourWay: also allow custom lines FanDuel doesn't post (same-game parlays only).
async function scorePlayer(g, p, totalPct = 0.5, yourWay = false) {
  if (/out|doubtful/i.test(p.injury || "")) return [];
  if (!degenAllows(g[p.side].abbr)) return []; // Degen mode: only the group's teams
  const lines = await getPlayerLines(g, p.name, p.id);
  if (!lines || !Object.keys(lines).length) return [];
  const { rows, season } = await loadGameLog(p.id);
  if (rows.length < 3) return [];
  const team = g[p.side];
  const opp = g[p.side === "home" ? "away" : "home"];
  const factor = opponentFactor(opp.id);
  const last5 = rows.slice(0, 5);
  const out = [];
  const lowCatch = sportOf(state.league) === "football" && !isPassCatcher(rows);
  for (const [key, l] of Object.entries(lines)) {
    const statKey = l.statKey || key;
    if (lowCatch && CATCH_PROPS.has(key)) continue; // no catch/yardage props on players who barely catch the ball
    const mu = await matchupFor(opp.id, p.pos, key).catch(() => null);
    const est = (0.6 * avg(last5, statKey) + 0.4 * avg(rows, statKey)) * factor;
    if (!l.yes) cheatNote({ g, p, team, opp, key, statKey, l, rows, season, label: PROP_LABEL[key] || key, tough: !!mu?.tough });
    // The app's own best line for this prop (YourWay / alternate), from smartlines.js.
    const smart = l.yes ? null : smartPick({ rows, statKey, est, l, mu, injury: p.injury, yourWay });
    if (smart) {
      out.push({
        id: `${g.id}|${p.name}|${PROP_LABEL[key] || key}|${smart.side}|smart`, smart: true,
        player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
        stat: PROP_LABEL[key] || key, statKey: key, gradeKey: statKey, league: state.league, yes: false,
        ...smart, est: Math.round(est * 10) / 10, postedLine: l.line, edgeAbs: Math.abs(est - smart.line) / Math.max(smart.line, 5),
        oppDef: opp.def, oppN: opp.n, injury: p.injury || "", on: true,
        matchup: mu && (mu.tough || mu.soft) ? (mu.tough ? "tough matchup" : "soft matchup") : "",
      });
    }
    // FanDuel "X+" alternate line this player keeps clearing (alttrends.js).
    const at = l.yes || mu?.tough ? null : altTrend({ rows, statKey, l, opp: opp.abbr, home: p.side === "home" });
    if (at) {
      // How likely vs what the price implies, nudged up against a soft defense (Top 10 ranks on this).
      const oppDefPct = opp.def && opp.n ? opp.def / opp.n : 0.5;
      const aProb = Math.min(0.97, at.all / at.n * 0.6 + at.l5 / at.l5n * 0.4 + (mu?.soft ? 0.03 : 0) + (oppDefPct - 0.5) * 0.06);
      out.push({
        id: `${g.id}|${p.name}|${PROP_LABEL[key] || key}|over|alt${at.thr}`, alt: true, smart: true,
        player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
        away: g.away.abbr, home: g.home.abbr,
        stat: PROP_LABEL[key] || key, statKey: key, gradeKey: statKey, league: state.league, yes: false,
        side: "over", line: at.line, thr: at.thr, odds: at.odds, dec: at.dec, source: at.source, priceSource: at.source,
        prob: aProb, value: aProb - 1 / at.dec, est: Math.round(est * 10) / 10, l5Rate: at.l5 / at.l5n,
        oppDef: opp.def, oppN: opp.n, matchup: mu?.soft ? "soft matchup" : "",
        l5Hits: at.l5, l5n: at.l5n, allHits: at.all, n: at.n, vsHits: at.vs, vsn: at.vsn, haHits: at.ha, han: at.han,
        l5: `${at.l5}/${at.l5n}`, season: `${at.all}/${at.n}`, on: true,
      });
    }
    // Safe X+ rung for the ladder parlays (ladder.js): cleared in 8+ of the last 10.
    xmasCollect({ g, p, team, opp, key, statKey, l, rows });
    const sr = l.yes ? null : safeRung({ rows, statKey, l, opp: opp.abbr, home: p.side === "home" });
    if (sr && !(mu?.tough && sr.l10 < sr.l10n)) {
      out.push({
        id: `${g.id}|${p.name}|${PROP_LABEL[key] || key}|over|lad${sr.thr}`, ladder: true, smart: true,
        player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
        away: g.away.abbr, home: g.home.abbr,
        stat: PROP_LABEL[key] || key, statKey: key, gradeKey: statKey, league: state.league, yes: false,
        side: "over", line: sr.line, thr: sr.thr, postedLine: l.line, odds: sr.odds, dec: sr.dec, source: sr.source, priceSource: sr.source,
        matchup: mu?.soft ? "soft matchup" : "",
        l10Hits: sr.l10, l10n: sr.l10n, l5Hits: sr.l5, l5n: sr.l5n, allHits: sr.all, n: sr.n,
        l5: `${sr.l5}/${sr.l5n}`, season: `${sr.all}/${sr.n}`, on: true,
      });
    }
    // Anytime TD scorer for the football SGP+ (ladder.js): scored in half or more of his games.
    if (key === "anytimeTd") {
      const h = hits(rows, statKey, "over", 0.5);
      // No posted price (some feeds post TD scorers without odds): estimate from how often he scores.
      const guess = h.n ? Math.min(0.65, Math.max(0.15, (h.all / h.n) * 0.75)) * 1.07 : 0; // books rarely go past about -250 on a TD
      const odds = l.over ?? (guess ? american(1 / guess) : null);
      const dec = decimal(odds);
      if (h.n >= 4 && h.all / h.n >= 0.5 && dec && dec <= 2.6) {
        out.push({
          id: `${g.id}|${p.name}|Anytime TD|td`, tdPick: true, smart: true,
          player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
          away: g.away.abbr, home: g.home.abbr,
          stat: "Anytime TD", statKey: key, gradeKey: statKey, league: state.league, yes: true,
          side: "over", line: 0.5, odds, dec, source: l.over == null ? "estimated" : "posted",
          l5Hits: h.l5, l5n: h.l5n, allHits: h.all, n: h.n, l10Hits: h.all, l10n: h.n,
          l5: `${h.l5}/${h.l5n}`, season: `${h.all}/${h.n}`, on: true,
        });
      }
    }
    // A short-priced version of this prop for the Bank builder (bank.js).
    const safe = l.yes ? null : smartPick({ rows, statKey, est, l, mu, injury: p.injury, bank: true });
    if (safe) {
      out.push({
        id: `${g.id}|${p.name}|${PROP_LABEL[key] || key}|${safe.side}|${safe.line}|bank`, smart: true, bank: true,
        player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
        stat: PROP_LABEL[key] || key, statKey: key, gradeKey: statKey, league: state.league, yes: false,
        ...safe, est: Math.round(est * 10) / 10, postedLine: l.line,
        oppDef: opp.def, oppN: opp.n, injury: p.injury || "", on: true,
        matchup: mu && (mu.tough || mu.soft) ? (mu.tough ? "tough matchup" : "soft matchup") : "",
      });
    }
    for (const side of ["over", "under"]) {
      const odds = side === "over" ? l.over : l.under;
      const dec = decimal(odds);
      if (!dec || dec < ODDS_RANGE[0] || dec > (l.maxDec || ODDS_RANGE[1])) continue;
      const h = hits(rows, statKey, side, l.line);
      const edge = side === "over" ? est - l.line : l.line - est;
      const edgePct = l.line ? edge / l.line : 0;
      const oppDefPct = opp.def && opp.n ? opp.def / opp.n : 0.5;
      // Matchup nudge: overs like bad defenses, unders like good ones.
      const matchup = (side === "over" ? oppDefPct - 0.5 : 0.5 - oppDefPct) * 0.08;
      let prob = 0.45 * (h.all / h.n) + 0.3 * (h.l5 / h.l5n)
        + 0.25 * (0.5 + Math.max(-0.3, Math.min(0.3, edgePct * 2))) + matchup
        - (p.injury ? 0.05 : 0);
      // Defense vs position: no scoring overs into a tough matchup; small nudges otherwise.
      // Defense vs position for this exact stat: no overs into a tough matchup; small nudges otherwise.
      if (mu?.tough && side === "over") continue;
      if (mu?.tough && side === "under") prob += 0.03;
      if (mu?.soft && side === "over") prob += 0.03;
      if (mu?.soft && side === "under") prob -= 0.03;
      const value = prob - 1 / dec;
      if (prob < 0.55 || value <= 0 || edge <= 0) continue;
      if (side === "under" && (prob < UNDER_BAR.prob || value < UNDER_BAR.value)) continue;
      const label = PROP_LABEL[key] || key;
      out.push({
        id: `${g.id}|${p.name}|${label}|${side}`,
        player: p.name, playerId: p.id, team: team.abbr, opp: opp.abbr, gameId: g.id, date: g.date.toISOString(),
        stat: label, statKey: key, gradeKey: statKey, league: state.league, side, line: l.line, odds, dec, yes: !!l.yes,
        est: Math.round(est * 10) / 10, l5: `${h.l5}/${h.l5n}`, season: `${h.all}/${h.n}`,
        l5Rate: h.l5 / h.l5n, prob, value, edgeAbs: Math.abs(edge) / Math.max(l.line, 5), // tiny lines don't count as big edges
        oppDefPct, oppDef: opp.def, oppN: opp.n, totalPct,
        injury: p.injury || "", matchup: mu && (mu.tough || mu.soft) ? (mu.tough ? "tough matchup" : "soft matchup") : "", on: true,
      });
    }
  }
  if (degenOn()) out.forEach((c) => { c.owner = degenOwner(team.abbr); });
  return out;
}

async function buildCandidates(progress) {
  XMAS_POOL[xmasKey()] = []; // Christmas Challenge picks fill in while this slate is scored (xmas.js)
  if (sportOf(state.league) === "hockey") return hockeyCandidates(progress); // nhl.js
  const games = state.games.filter((g) => g.state === "pre");
  if (!games.length) throw new Error("No upcoming games on this day.");
  const totals = games.map((g) => g.odds?.total || 0).sort((a, b) => a - b);
  const totalPct = (t) => (totals.length > 1 ? totals.indexOf(t) / (totals.length - 1) : 0.5);

  progress(`Finding key players in ${games.length} games…`);
  const perGame = await pool(games, 4, gamePlayers);
  const jobs = [];
  games.forEach((g, i) => (perGame[i] || []).forEach((p) => jobs.push({ g, p })));

  const blowouts = games.filter(isBlowout);
  if (blowouts.length) {
    progress(`Finding bench players in ${blowouts.length} possible blowout${blowouts.length === 1 ? "" : "s"}…`);
    const benches = await pool(blowouts, 3, (g) => benchPlayers(g, perGame[games.indexOf(g)] || []));
    blowouts.forEach((g, i) => (benches[i] || []).forEach((p) => jobs.push({ g, p })));
  }

  progress("Checking defense vs position for every team…");
  await loadSlateDvp().catch(() => null);

  let done = 0;
  const results = await pool(jobs, 6, async ({ g, p }) => {
    const legs = await scorePlayer(g, p, totalPct(g.odds?.total || 0));
    progress(`Checking players… ${++done}/${jobs.length}`);
    return legs;
  });

  // Projected blowouts: backups get garbage-time minutes, starters may sit late.
  for (const g of blowouts) {
    for (const side of ["away", "home"]) {
      const idx = jobs.map((j, i) => i).filter((i) => jobs[i].g === g && jobs[i].p.side === side);
      const starters = await starterIds(idx.map((i) => jobs[i].p));
      for (const i of idx) {
        const bench = !starters.has(jobs[i].p.id);
        for (const l of results[i] || []) {
          l.blowout = true;
          l.bench = bench;
          const over = l.side === "over" || l.yes;
          if (bench && over) { l.prob += 0.03; l.value += 0.03; l.matchup = [l.matchup, "backup, blowout spot"].filter(Boolean).join(" · "); }
          if (!bench && over) { l.prob -= 0.04; l.value -= 0.04; }
        }
      }
    }
  }
  return results.flat().filter(Boolean).sort((a, b) => rank(b) - rank(a));
}

function buildParlays(cands) {
  return atLeastMin((k) => buildThemed(cands, THEMES.slice(0, k)), THEMES.length);
}

function buildThemed(cands, themes) {
  const used = new Set(); // leg ids and player+stat keys already taken by any parlay
  const parlays = themes.map((t) => ({ ...t, legs: [] }));
  const decOf = (p) => p.legs.reduce((d, l) => d * l.dec, 1);
  const full = (p) => p.legs.length >= MAX_LEGS || (p.legs.length >= MIN_LEGS && slip.stake * decOf(p) >= TARGET.goal);
  const cap = perGameCap(cands);

  const canAdd = (p, c) => !used.has(c.id) && !used.has(`${c.player}|${c.stat}`) && underOk(p, c)
    && playerOk(p.legs, c)
    && p.legs.filter((l) => l.gameId === c.gameId).length < cap;

  // Round-robin, one leg per parlay per pass, so no theme hogs the best picks.
  let progress = true;
  while (progress) {
    progress = false;
    for (const p of parlays) {
      if (full(p)) continue;
      const themed = cands.filter((c) => p.fit(c) && canAdd(p, c));
      if (p.sort) themed.sort(p.sort);
      const pick = themed[0] || cands.find((c) => canAdd(p, c));
      if (!pick) continue;
      p.legs.push({ ...pick });
      used.add(pick.id);
      used.add(`${pick.player}|${pick.stat}`);
      progress = true;
    }
  }
  return parlays.filter((p) => p.legs.length >= 2);
}

function reason(l) {
  const bits = [`est ${l.est}`, `hit ${l.l5} last 5`];
  if (l.sport) bits.unshift(l.sport);
  if (l.oppDef) bits.push(`vs ${ordinal(l.oppDef)} D`);
  if (l.postedLine != null && l.line !== l.postedLine) bits.push(`FanDuel posted ${l.postedLine}`);
  if (l.priceSource === "estimated" && !l.bank) bits.push("YourWay line, price estimated");
  if (l.matchup) bits.push(l.matchup);
  if (l.injury) bits.push(l.injury);
  if (l.owner) bits.push(`🎲 ${l.owner}'s team`);
  return bits.join(" · ");
}

function renderParlays(parlays, opts = {}) {
  if (!parlays.length) {
    $("sheet-body").innerHTML = `${opts.header || ""}<p class="status">${opts.empty || "Not enough strong picks on this slate to build parlays. Try another day or league."}</p>`;
    return;
  }
  $("sheet-body").innerHTML = `
    ${opts.header || ""}
    <div class="settings-actions top-actions">
      <button class="btn primary" data-use-parlay="all">Add all ${parlays.length} to slip</button>
      <button class="btn" data-open-slip>Open slip</button>
    </div>
    <p class="note">${opts.intro || "Built from offense vs defense ranks, defense vs position, recent form, season hit rate, the app's estimate vs FanDuel's line, and game totals. No pick appears in more than one parlay."} Payouts are at your ${stakeLabel()} stake.</p>
    ${parlays.map((p, i) => {
      const dec = p.legs.reduce((d, l) => d * l.dec, 1);
      const pay = slip.stake * dec;
      const inRange = pay >= TARGET.low && pay <= TARGET.high;
      return `
      <div class="auto">
        <div class="auto-head"><b>${i + 1}. ${p.name}</b><span class="${inRange ? "in" : "out"}">${american(dec)} · ${money(pay)}</span></div>
        <small class="auto-why">${p.why}</small>
        ${p.legs.map((l) => `
          <div class="auto-leg">
            <div><b>${l.player}</b> ${legText(l)} <span class="muted">${l.team} vs ${l.opp}</span><br>
            <small>${reason(l)}</small></div>
            <span class="leg-odds">${l.odds}</span>
          </div>`).join("")}
        <button class="btn primary" data-use-parlay="${i}">Add to slip</button>
      </div>`;
    }).join("")}
    <p class="note">${opts.outro || "These are picks from a simple model, not guarantees. Same-game legs get repriced by FanDuel."}</p>`;
  sheet.autoParlays = parlays;
}

const AUTO_MODES = {
  basketball: [
    ["ladder", "Same-game ladder (6-9 X+ legs)"], ["pergame", "One X+ leg per game (8 games)"], ["smart", "Best lines pool"], ["altplus", "Alt-line SGP+ (multi-game)"], ["alt", "Alternate lines (SGP)"], ["mixed", "Mixed: 5 themed parlays"], ["blowout", "Blowout bench overs"], ["threes", "3-pointers made"], ["totalRebounds", "Rebounds"],
    ["assists", "Assists"], ["points", "Points"], ["pra", "Pts + Reb + Ast"],
  ],
  football: [
    ["fbplus", "SGP+: TD + passing + catches (10 legs)"], ["ladder", "Same-game ladder (6-9 X+ legs)"], ["pergame", "One X+ leg per game (8 games)"], ["smart", "Best lines pool"], ["altplus", "Alt-line SGP+ (multi-game)"], ["alt", "Alternate lines (SGP)"], ["mixed", "Mixed: 5 themed parlays"], ["blowout", "Blowout bench overs"], ["anytimeTd", "Anytime TD"], ["passingYards", "Passing yards"],
    ["rushingYards", "Rushing yards"], ["receivingYards", "Receiving yards"], ["receptions", "Receptions"],
  ],
  hockey: [
    ["nhlsurvivor", "NHL survivor: 5-6 legs, 1 per game"], ["nhlmoon", "NHL moonshot: 7-8 legs (+2+ goals spot)"], ["nhlgoals", "NHL goal scorers + 2+ goal spots"],
  ],
};

// 5 parlays from one prop type, best picks spread snake-style so #1 isn't the only good one.
function buildStatParlays(cands, statKey, label, fit = (c) => c.statKey === statKey) {
  return atLeastMin((k) => buildStatN(cands, label, fit, k), 5);
}

function buildStatN(cands, label, fit, count) {
  // Overs first: an under only fills a spot when no over is left.
  const pool = cands.filter(fit).sort((a, b) => (a.side === "under") - (b.side === "under"));
  const parlays = Array.from({ length: count }, (_, i) => ({ name: `${label} #${i + 1}`, why: "", legs: [] }));
  const used = new Set();
  const cap = perGameCap(pool);
  const full = (p) => p.legs.length >= MAX_LEGS || (p.legs.length >= MIN_LEGS && slip.stake * p.legs.reduce((d, l) => d * l.dec, 1) >= TARGET.goal);
  const canAdd = (p, c) => !used.has(c.id) && !used.has(`${c.player}|${c.stat}`) && underOk(p, c)
    && playerOk(p.legs, c)
    && p.legs.filter((l) => l.gameId === c.gameId).length < cap;
  let round = 0;
  let progress = true;
  while (progress) {
    progress = false;
    const order = round++ % 2 ? [...parlays].reverse() : parlays;
    for (const p of order) {
      if (full(p)) continue;
      const pick = pool.find((c) => canAdd(p, c));
      if (!pick) continue;
      p.legs.push({ ...pick });
      used.add(pick.id);
      used.add(`${pick.player}|${pick.stat}`);
      progress = true;
    }
  }
  const out = parlays.filter((p) => p.legs.length >= 2);
  out.forEach((p) => {
    const overs = p.legs.filter((l) => l.side === "over").length;
    p.why = `${overs} over${overs === 1 ? "" : "s"}, ${p.legs.length - overs} under${p.legs.length - overs === 1 ? "" : "s"}, picked on hit rate, estimate vs line and how the opponent defends this stat`;
  });
  return out;
}

// Prop-type options for whichever sports are on (basketball's, football's, or both).
function autoModes(leagues) {
  const sports = new Set(leagues.map(sportOf));
  const seen = new Set();
  return ["basketball", "football", "hockey"].filter((s) => sports.has(s))
    .flatMap((s) => AUTO_MODES[s])
    .filter(([k]) => !seen.has(k) && seen.add(k));
}

function renderAuto() {
  const c = sheet.autoAll;
  const modes = autoModes(c.leagues);
  const mode = modes.some(([k]) => k === sheet.autoMode) ? sheet.autoMode : modes[0][0];
  const label = modes.find(([k]) => k === mode)[1];
  const all = withoutSaved(c.cands);
  const header = `${sportChips()}${c.failed.length ? `<p class="note">Couldn't load ${c.failed.join(", ")} right now.</p>` : ""}<label class="mode"><span>Build</span><select id="auto-mode">${modes
    .map(([k, l]) => `<option value="${k}" ${k === mode ? "selected" : ""}>${l}</option>`).join("")}</select></label>${skippedNote(all)}`;
  sheet.smart = null;
  if (mode.startsWith("nhl")) return renderHockey(header, all.filter((c) => c.nhl), mode);
  const allNoHockey = all.filter((c) => !c.nhl);
  all.length = 0; all.push(...allNoHockey); // hockey legs only go in the NHL builds
  if (mode === "fbplus") return renderFootballPlus(header, all);
  if (mode === "ladder" || mode === "pergame") return renderLadder(header, all, mode);
  if (mode === "smart") return renderSmart(header, all);
  if (mode === "alt") return renderAltTrends(header, all);
  if (mode === "altplus") return renderAltPlus(header, all);
  const cands = postedOnly(all);
  const parlays = mode === "mixed" ? buildParlays(cands)
    : mode === "blowout" ? buildStatParlays(cands, null, "Blowout bench", (c) => c.bench && (c.side === "over" || c.yes))
    : buildStatParlays(cands, mode, label);
  renderParlays(parlays, {
    header,
    intro: mode === "mixed" ? undefined
      : mode === "blowout" ? `Bench players in games with a big spread (NBA 10+, college hoops 14+, NFL 10+, college football 17+), where starters may sit late and backups get extra minutes. Overs only.`
      : `Only ${label.toLowerCase()} props. Each pick is checked against how tonight's opponent defends that stat at the player's position, plus recent form, season hit rate and the estimate vs FanDuel's line. No pick appears in more than one parlay.`,
    empty: mode === "blowout" ? "No bench players with FanDuel props in a projected blowout on this slate." : `Not enough strong ${mode === "mixed" ? "" : `${label.toLowerCase()} `}picks on this slate. Try another prop type, day or sport.`,
  });
}

// Picks already in a saved slip (same game, player and stat, either side) are left out of
// every auto build, so new parlays never double up on what you've already bet.
const savedKey = (l) => `${l.gameId}|${l.player}|${l.gradeKey}`;
function withoutSaved(cands) {
  const taken = new Set(slip.saved.flatMap((s) => s.legs.map(savedKey)));
  const kept = cands.filter((c) => !taken.has(savedKey(c)));
  kept.skipped = cands.length ? new Set(cands.filter((c) => taken.has(savedKey(c))).map(savedKey)).size : 0;
  return kept;
}

// Legs on FanDuel's posted lines only (the "Best lines" pool has its own picks).
const postedOnly = (cands) => cands.filter((c) => !c.smart);

function skippedNote(cands) {
  return cands.skipped ? `<p class="note">Left out ${cands.skipped} pick${cands.skipped === 1 ? "" : "s"} already in your saved slips.</p>` : "";
}

// Score the slate once per league and day (10 min); auto parlays and hottest picks share it.
async function slateCandidates(progress) {
  const key = `${state.league}.${ymd(state.date)}`;
  if (sheet.autoCache?.key !== key || Date.now() - sheet.autoCache.at > 10 * 60 * 1000) {
    sheet.autoCache = { key, at: Date.now(), cands: await buildCandidates(progress) };
  }
  return sheet.autoCache.cands;
}

async function openAutoParlays() {
  sheet.game = null;
  sheet.reopen = openAutoParlays;
  $("sheet-back").hidden = true;
  $("sheet-title").textContent = "⚡ Auto parlays";
  openSheet();
  const status = chipStatus;
  status("Finding picks…");
  // Every sport that's on, scored once per day (10 min); switching prop types reuses it.
  const r = await sportsCandidates(status);
  if (!r) return;
  if (!r.games) return status("No games left to start on this day in the sports you picked. Use ‹ › on the main screen to change the day.");
  sheet.autoAll = { cands: r.all.sort((a, b) => rank(b) - rank(a)), leagues: r.leagues, failed: r.failed };
  renderAuto();
}

$("auto").addEventListener("click", openAutoParlays);

$("sheet-body").addEventListener("change", (e) => {
  if (e.target.id !== "auto-mode") return;
  sheet.autoMode = e.target.value;
  renderAuto();
});

$("sheet-body").addEventListener("click", (e) => {
  if (e.target.closest("[data-open-slip]")) return openSlip();
  const b = e.target.closest("[data-use-parlay]");
  if (!b || !sheet.autoParlays) return;
  const which = b.dataset.useParlay;
  const chosen = which === "all" ? sheet.autoParlays : [sheet.autoParlays[+which]];
  // Add to whatever is already in the slip; every leg starts checked so you can uncheck the ones you don't want.
  for (const p of chosen) {
    for (const l of p.legs) {
      if (slip.legs.some((x) => x.id === l.id)) continue;
      const { id, player, playerId, team, opp, gameId, date, stat, gradeKey, statKey, source, league, side, line, odds, est, l5, season, yes } = l;
      slip.legs.push({ id, player, playerId, team, opp, gameId, date, stat, gradeKey, statKey, source, league, side, line, odds, est, l5, season, yes, group: p.name, on: true });
    }
  }
  persist();
  const buttons = which === "all" ? $("sheet-body").querySelectorAll("[data-use-parlay]") : [b];
  buttons.forEach((x) => { x.textContent = "Added ✓"; x.classList.remove("primary"); });
});
