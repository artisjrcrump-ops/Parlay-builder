// 📸 Copy a parlay: Artis drops screenshots of a FanDuel ticket (one or more, a long ticket
// usually takes two) and the app makes new tickets shaped the same way with different players:
// same number of legs, same kind of leg in each spot (6+ AST, 20+ PTS...), same-game blocks kept
// together, one game per leg where the ticket did that, and total odds close to the ticket's.
// The screenshot is read on the phone (Tesseract, from screenshot.js); nothing is uploaded.
// Legs come from the day's scored slate (every sport turned on with the chips): the X+ rungs the
// ladder builder trusts (cleared 8+ of last 10), FanDuel's alt lines, TD and goal scorers.
// Shares globals from the other scripts (sheet, slip, $, decimal, american, money, persist,
// openSheet, openSlip, sportsCandidates, chipStatus, sportChips, playerOk, ladderScore,
// loadOcr, legText, GAME_WX).

const COPY_TICKETS = 3;
const COPY_DEC = [1.12, 2.6]; // about -800 to +160 a leg

// FanDuel's words for each stat -> the app's stat keys. Order matters: longer phrases first.
const COPY_STATS = [
  [/pts\s*\+\s*reb\s*\+\s*ast|points\s*\+\s*rebounds\s*\+\s*assists|\bpra\b/i, "pra", "PRA"],
  [/pts\s*\+\s*reb|points\s*\+\s*rebounds/i, "pr", "P+R"],
  [/pts\s*\+\s*ast|points\s*\+\s*assists/i, "pa", "P+A"],
  [/reb\s*\+\s*ast|rebounds\s*\+\s*assists/i, "ra", "R+A"],
  [/made\s*threes|threes|3[\s-]*pointers?|3pt|3pm/i, "threes", "3PM"],
  [/passing\s*(yds|yards)|pass\s*yds/i, "passingYards", "Pass Yds"],
  [/rushing\s*\+\s*receiving|rush\s*\+\s*rec/i, "rushRec", "Rush+Rec Yds"],
  [/rushing\s*(yds|yards)|rush\s*yds/i, "rushingYards", "Rush Yds"],
  [/receiving\s*(yds|yards)|rec\s*yds/i, "receivingYards", "Rec Yds"],
  [/receptions|catches/i, "receptions", "Rec"],
  [/any\s*time\s*(touchdown|td)|anytime\s*td|to\s*score\s*a\s*td/i, "anytimeTd", "Anytime TD"],
  [/shots\s*on\s*goal|\bsog\b/i, "shotsTotal", "SOG"],
  [/any\s*time\s*goal|anytime\s*goal|goal\s*scorer/i, "anytimeGoal", "Anytime goal"],
  [/\bgoals\b/i, "goals", "Goals"],
  [/rebounds|\breb\b/i, "totalRebounds", "REB"],
  [/assists|\bast\b/i, "assists", "AST"],
  [/points|\bpts\b/i, "points", "PTS"],
  [/steals/i, "steals", "STL"],
  [/blocks/i, "blocks", "BLK"],
];
const statOf = (s) => COPY_STATS.find(([re]) => re.test(s));

const C_ODDS = /(?:^|[\s(])([+\-−–]\s?\d{3,5})(?=[\s)]|$)/g;
const cOdds = (s) => parseInt(s.replace(/[−–]/, "-").replace(/\s/g, ""), 10);
const firstOdds = (s) => [...(s || "").matchAll(C_ODDS)].map((m) => cOdds(m[1])).find((o) => Math.abs(o) >= 100 && Math.abs(o) < 100000);
const GAME_RE = /([A-Za-z0-9.'& ]{4,}?)\s+(?:@|at|vs\.?|v)\s+([A-Za-z0-9.'& ]{4,}?)(?:\s+\d{1,2}:\d{2}\s*[AP]M.*|\s+(?:Today|Tomorrow|Live).*)?$/i;
const TIME_RE = /(\d{1,2}:\d{2}\s*[AP]M)/i;
const cleanName = (s) => s.normalize("NFC").replace(/[+\-−–]\s?\d{3,5}/g, " ").replace(/[^A-Za-zÀ-ÿ.' \-]/g, " ")
  .replace(/\s+/g, " ").trim().split(" ").filter((w) => w.length > 1 || /^[A-Z]\.?$/.test(w)).join(" ");
const plainWords = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
const SKIP_LINE = /same game parlay|^sgp\b|my bets|open|settled|cash ?out|total (payout|charged|wager)|bet protect|location verified|rewards|live now|all sports|^home\b|reuse|share|^pin\b/i;

// Read one screenshot's text into legs + the ticket's stake/payout/total odds.
// A FanDuel leg is a player line ("Isaiah Joe  -176") then a rung line ("15+ POINTS"), then the
// game line ("Detroit Pistons @ Philadelphia 76ers  7:10PM ET"). A same-game block starts with
// "Same Game Parlay  -121" and its game line, then legs that have no price of their own.
function parseTicket(text) {
  const lines = text.split("\n").map((l) => l.replace(/[|©®]/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const legs = [];
  let group = null; // the open same-game block
  let groups = 0;
  let pending = []; // legs waiting for their game line
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/same game parlay|\bSGP\b/i.test(ln)) {
      pending.forEach((l) => { l.game ||= ""; });
      pending = [];
      group = { id: ++groups, odds: firstOdds(ln) ?? firstOdds(lines[i + 1]), game: "", time: "" };
      continue;
    }
    const gm = !statOf(ln) && ln.match(GAME_RE);
    if (gm && !/\d\+/.test(ln)) {
      const game = `${gm[1].trim()} @ ${gm[2].trim()}`;
      const time = (ln.match(TIME_RE) || lines[i + 1]?.match(TIME_RE) || [])[1] || "";
      if (group && !group.game && !pending.length) {
        group.game = game; group.time = time; // block header: its legs come after this
      } else {
        pending.forEach((l) => { l.game = game; l.time = time; });
        pending = [];
        if (group?.game) group = null;
      }
      continue;
    }
    // A rung: "15+ POINTS", "Over 25.5 Points", "Anytime Touchdown Scorer"
    const st = statOf(ln);
    const rung = ln.match(/(\d+(?:\.\d)?)\s*\+/);
    const ou = ln.match(/\b(over|under)\s+(\d+(?:\.\d)?)/i);
    const yes = st && ["anytimeTd", "anytimeGoal"].includes(st[1]);
    if (!st || (!rung && !ou && !yes) || SKIP_LINE.test(ln)) continue;
    // The player's name is on this line (before the rung) or the closest line above it.
    let name = cleanName(ln.slice(0, (rung || ou || { index: 0 }).index));
    let nameLine = ln;
    for (let k = 1; plainWords(name).length < 2 && k <= 2 && i - k >= 0; k++) {
      if (SKIP_LINE.test(lines[i - k]) || statOf(lines[i - k])) break;
      name = cleanName(lines[i - k]);
      nameLine = lines[i - k];
    }
    if (plainWords(name).length < 2) continue;
    const ownOdds = firstOdds(ln) ?? firstOdds(nameLine);
    const leg = {
      player: name, statKey: st[1], stat: st[2],
      thr: rung ? parseFloat(rung[1]) : ou && ou[1].toLowerCase() === "over" ? Math.floor(parseFloat(ou[2])) + 1 : null,
      side: ou ? ou[1].toLowerCase() : "over", line: ou ? parseFloat(ou[2]) : rung ? parseFloat(rung[1]) - 0.5 : 0.5,
      yes: !!yes, odds: ownOdds ?? null, game: "", time: "",
    };
    // A leg with its own price ends any same-game block it was under.
    if (group && ownOdds == null) {
      leg.group = group.id; leg.groupOdds = group.odds; leg.game = group.game; leg.time = group.time;
    } else {
      if (group?.game) group = null;
      pending.push(leg);
    }
    legs.push(leg);
  }
  // Stake and payout: "$15.00 ... $1,197.73 TOTAL PAYOUT"
  const dollars = [];
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/\$\s?([\d,]+\.\d{2})/g)) dollars.push({ v: parseFloat(m[1].replace(/,/g, "")), i, l });
  });
  const payLine = lines.findIndex((l) => /total payout|to win|payout/i.test(l));
  let stake = null;
  let payout = null;
  if (payLine >= 0) {
    const near = dollars.filter((d) => Math.abs(d.i - payLine) <= 1 && !/charged|balance/i.test(lines[d.i]));
    if (near.length >= 2) { stake = Math.min(...near.map((d) => d.v)); payout = Math.max(...near.map((d) => d.v)); }
    else if (near.length === 1) payout = near[0].v;
  }
  if (!stake) {
    const s = lines.find((l) => /wager|stake|bet amount/i.test(l));
    const m = s && s.match(/\$\s?([\d,]+\.\d{2})/);
    if (m) stake = parseFloat(m[1].replace(/,/g, ""));
  }
  // A big "+7885" on the slip is the ticket's own price.
  const bigPlus = [...text.matchAll(C_ODDS)].map((m) => cOdds(m[1])).filter((o) => o >= 1000);
  return { legs, stake, payout, odds: bigPlus.length ? Math.max(...bigPlus) : null };
}

// Two screenshots of one long ticket overlap: merge them, filling in what one of them missed.
function mergeTickets(parts) {
  const out = { legs: [], stake: null, payout: null, odds: null };
  const key = (l) => `${plainWords(l.player).pop()}|${l.statKey}|${l.thr ?? l.line}`;
  let groupBase = 0;
  for (const p of parts) {
    const maxGroup = Math.max(0, ...p.legs.map((l) => l.group || 0));
    for (const l of p.legs) {
      const twin = out.legs.find((x) => key(x) === key(l));
      if (twin) {
        twin.odds ??= l.odds; twin.game ||= l.game; twin.time ||= l.time;
        if (!twin.group && l.group) { twin.group = l.group + groupBase; twin.groupOdds = l.groupOdds; }
        continue;
      }
      out.legs.push({ ...l, group: l.group ? l.group + groupBase : undefined });
    }
    groupBase += maxGroup;
    out.stake ??= p.stake; out.payout ??= p.payout; out.odds ??= p.odds;
  }
  return out;
}

// What a leg of the original ticket was worth, so each spot in the copy can aim for it.
// Same-game legs share their block's price (split evenly); legs with no price read count as -190.
function ticketShape(t) {
  const blocks = {};
  t.legs.forEach((l) => { if (l.group) (blocks[l.group] ||= []).push(l); });
  const legs = t.legs.map((l) => {
    let dec = decimal(l.odds);
    if (l.group) dec = decimal(l.groupOdds) ? decimal(l.groupOdds) ** (1 / blocks[l.group].length) : null;
    return { ...l, dec: dec || decimal(-190) };
  });
  const legDec = legs.reduce((d, l) => d * l.dec, 1);
  const stake = t.stake || slip.stake;
  const target = t.payout && t.stake ? t.payout / t.stake : t.odds ? 1 + t.odds / 100 : legDec;
  const games = new Set(legs.map((l) => l.game || l.player)).size;
  return { legs, target, stake, games, onePerGame: games === legs.length };
}

// How much we trust a pick (0..1): last-10 rate for ladder rungs, the model's chance otherwise.
function copyTrust(c) {
  if (c.ladder) return Math.min(1, ladderScore(c) / 3.5);
  if (c.l10Hits != null && c.l10n) return c.l10Hits / c.l10n;
  return Math.min(0.95, c.prob ?? c.l5Rate ?? 0.6);
}

const sameStat = (a, b) => a === b || (a === "goals" && b === "anytimeGoal") || (a === "anytimeGoal" && b === "goals");
// Points/assists first when the ticket's stat isn't on the board (threes and big-man boards lost most).
const FALLBACK_ORDER = ["points", "assists", "pa", "pra", "pr", "ra", "receptions", "receivingYards", "rushingYards", "passingYards", "anytimeTd", "shotsTotal", "anytimeGoal", "totalRebounds", "threes"];

const pkey = (name) => { const w = plainWords(name); return `${w.slice(-1)[0]}|${w[0]?.[0]}`; };

function copyPool(cands, ticket, keepTicketPlayers = false) {
  const banned = new Set(keepTicketPlayers ? [] : ticket.legs.map((l) => pkey(l.player)));
  const seen = new Set();
  return cands.filter((c) => {
    if (seen.has(c.id) || c.side === "under" || !c.dec || c.dec < COPY_DEC[0] || c.dec > COPY_DEC[1]) return false;
    // X+ rungs the app trusts, TD/goal scorers, and FanDuel's main overs the model likes
    // (those cover the -120 to -180 legs that big tickets need).
    if (!(c.ladder || c.alt || c.tdPick || c.nhl || (!c.smart && c.side === "over"))) return false;
    if (copyTrust(c) < 0.55) return false; // only picks the app actually likes
    if (banned.has(pkey(c.player))) return false; // different players from the ticket
    seen.add(c.id);
    return true;
  });
}

// Does a scored game match the ticket's "Chicago Bulls @ Orlando Magic"?
function gameMatches(c, game) {
  if (!game || !c.gameName) return false;
  const want = plainWords(game);
  const have = plainWords(c.gameName);
  const nick = (ws) => ws.filter((w) => w.length > 2).slice(-1);
  const [away, home] = game.split("@").map((s) => plainWords(s));
  const [ha, hh] = c.gameName.split("@").map((s) => plainWords(s));
  if (away && home && ha && hh) return nick(away)[0] === nick(ha)[0] && nick(home)[0] === nick(hh)[0];
  return want.filter((w) => have.includes(w)).length >= 3;
}

// Build one copy. Spots are filled in the ticket's order; each spot looks for the same stat at a
// similar price, in the ticket's game when it has one, else a game the copy hasn't used yet.
// Then legs are swapped for a higher or lower rung until the total is close to the ticket's.
function copyTicket(shape, pool, avoid = new Set()) {
  const picked = [];
  const usedGames = new Set();
  const blockGame = {};
  const legsIn = (gid) => picked.filter((c) => c.gameId === gid).length;
  const blockGames = () => Object.values(blockGame);
  const ok = (c) => !avoid.has(c.id) && playerOk(picked, c) && !picked.some((p) => p.id === c.id);
  const fitFor = (spot) => (c) => {
    const statFit = sameStat(c.statKey, spot.statKey) ? 0 : 0.35 + Math.max(0, FALLBACK_ORDER.indexOf(c.statKey)) * 0.01;
    const price = Math.abs(Math.log(c.dec) - Math.log(spot.dec)) * 1.6;
    return statFit + price - copyTrust(c) + (avoid.has(c.player) ? 0.3 : 0); // later copies lean to other players
  };
  const place = (spot, best) => {
    picked.push({ ...best, copySpot: spot }); // a copy: the same pick can sit in another ticket
    if (!spot.group) usedGames.add(best.gameId);
  };
  // 1) same-game blocks: the ticket's own game if it's on the board, else the deepest unused game
  for (const spot of shape.legs.filter((l) => l.group)) {
    let gid = blockGame[spot.group];
    if (!gid) {
      const blockSize = shape.legs.filter((l) => l.group === spot.group).length;
      const depth = {};
      pool.filter(ok).forEach((c) => { if (!blockGames().includes(c.gameId)) depth[c.gameId] = (depth[c.gameId] || 0) + 1; });
      const own = pool.find((c) => gameMatches(c, spot.game) && depth[c.gameId] >= blockSize);
      const deepest = Object.entries(depth).filter(([, n]) => n >= blockSize).sort((a, b) => b[1] - a[1])[0];
      gid = own?.gameId || deepest?.[0];
      if (!gid) continue;
      blockGame[spot.group] = gid;
    }
    const best = pool.filter((c) => c.gameId === gid && ok(c)).sort((a, b) => fitFor(spot)(a) - fitFor(spot)(b))[0];
    if (best) place(spot, best);
  }
  // 2) single legs in the ticket's own games, then 3) the rest in games not used yet
  const singles = shape.legs.filter((l) => !l.group);
  const left = [];
  for (const spot of singles) {
    const own = pool.filter((c) => gameMatches(c, spot.game) && ok(c) && !usedGames.has(c.gameId) && !blockGames().includes(c.gameId));
    const best = own.sort((a, b) => fitFor(spot)(a) - fitFor(spot)(b))[0];
    if (best && fitFor(spot)(best) < 0.2) place(spot, best);
    else left.push(spot);
  }
  for (const spot of left) {
    const free = (c) => ok(c) && !blockGames().includes(c.gameId);
    let options = pool.filter((c) => free(c) && !usedGames.has(c.gameId));
    if (!options.length) options = pool.filter((c) => free(c) && legsIn(c.gameId) < 2); // more legs than games: 2 in a game
    const best = options.sort((a, b) => fitFor(spot)(a) - fitFor(spot)(b))[0];
    if (best) place(spot, best);
  }
  picked.sort((a, b) => shape.legs.indexOf(a.copySpot) - shape.legs.indexOf(b.copySpot));
  if (!picked.length) return null;
  // Tune the total: swap one leg at a time (same game, same stat when possible) toward the target.
  const total = () => picked.reduce((d, c) => d * c.dec, 1);
  for (let round = 0; round < 30; round++) {
    const gap = Math.log(shape.target) - Math.log(total());
    if (Math.abs(gap) < 0.06) break; // within about 6%
    let best = null;
    picked.forEach((c, i) => {
      const others = picked.filter((_, j) => j !== i);
      for (const alt of pool) {
        if (alt.gameId !== c.gameId || alt.id === c.id || avoid.has(alt.id) || !playerOk(others, alt) || others.some((o) => o.id === alt.id)) continue;
        const newGap = gap - (Math.log(alt.dec) - Math.log(c.dec));
        if (Math.abs(newGap) >= Math.abs(gap) - 0.02) continue;
        const cost = Math.abs(newGap) + (copyTrust(c) - copyTrust(alt)) * 0.8 + (sameStat(alt.statKey, c.copySpot?.statKey) ? 0 : 0.25);
        if (!best || cost < best.cost) best = { i, alt, cost };
      }
    });
    if (!best) break;
    picked[best.i] = { ...best.alt, copySpot: picked[best.i].copySpot };
  }
  return { legs: picked, dec: total() };
}


// Fix the ticket: keep the legs the app backs, lower the ones that reach too high, and replace
// the ones it can't back with a pick from the same game. Then nudge the new legs until the
// total is close to the ticket's again. Same legs count, same blocks.
function fixTicket(shape, pool) {
  const picked = [];
  const notes = [];
  const used = new Set();
  const byPlayer = (l) => pool.filter((c) => pkey(c.player) === pkey(l.player));
  for (const spot of shape.legs) {
    const mine = byPlayer(spot);
    // "Over 29.5" is the same bet as "30+"
    const eff = (c) => c.thr ?? (c.yes ? 1 : Math.floor(c.line) + 1);
    const same = mine.filter((c) => sameStat(c.statKey, spot.statKey));
    const top = same.sort((a, b) => eff(b) - eff(a))[0];
    const anyOf = mine[0];
    if (top && (spot.yes || eff(top) >= (spot.thr ?? eff(spot)))) {
      // The app's own safe rung is at or above his: keep his leg at his price.
      picked.push({ ...anyOf, ...top, id: `keep|${top.id}`, thr: spot.thr ?? top.thr, line: spot.line, odds: spot.odds != null ? (spot.odds > 0 ? `+${spot.odds}` : `${spot.odds}`) : top.odds,
        dec: spot.dec, kept: true, copySpot: spot, source: "your ticket" });
      notes.push("keep");
    } else if (top) {
      picked.push({ ...top, copySpot: spot, verdict: `lowered from ${spot.thr}+` });
      notes.push("lower");
    } else {
      picked.push({ copySpot: spot, empty: true, gameId: anyOf?.gameId, game: spot.game, player: spot.player });
      notes.push("swap");
    }
    if (picked.at(-1).player) used.add(picked.at(-1).player);
  }
  // Fill the spots it couldn't back: same game (from the ticket or the player's game), same stat if possible.
  const real = () => picked.filter((c) => !c.empty);
  picked.forEach((c, i) => {
    if (!c.empty) return;
    const spot = c.copySpot;
    const inGame = (x) => (c.gameId ? x.gameId === c.gameId : gameMatches(x, spot.game));
    const ok = (x) => !used.has(x.player) && playerOk(real(), x);
    const fit = (x) => (sameStat(x.statKey, spot.statKey) ? 0 : 0.35) + Math.abs(Math.log(x.dec) - Math.log(spot.dec)) * 1.6 - copyTrust(x);
    let options = pool.filter((x) => inGame(x) && ok(x));
    if (!options.length && !spot.group) options = pool.filter((x) => ok(x) && !picked.some((p) => p.gameId === x.gameId));
    const best = options.sort((a, b) => fit(a) - fit(b))[0];
    if (!best) { picked[i] = null; return; }
    picked[i] = { ...best, copySpot: spot, verdict: `in place of ${spot.player} ${spot.thr ? `${spot.thr}+ ` : ""}${spot.stat}` };
    used.add(best.player);
  });
  const legs = picked.filter(Boolean);
  // Bring the odds back up (or down) by moving the legs the app chose, never the ones it kept.
  const total = () => legs.reduce((d, c) => d * c.dec, 1);
  for (let round = 0; round < 30; round++) {
    const gap = Math.log(shape.target) - Math.log(total());
    if (Math.abs(gap) < 0.06) break;
    let best = null;
    legs.forEach((c, i) => {
      if (c.kept) return;
      const others = legs.filter((_, j) => j !== i);
      for (const alt of pool) {
        if (alt.gameId !== c.gameId || alt.id === c.id || !playerOk(others, alt) || others.some((o) => o.player === alt.player && o.statKey === alt.statKey)) continue;
        const newGap = gap - (Math.log(alt.dec) - Math.log(c.dec));
        if (Math.abs(newGap) >= Math.abs(gap) - 0.02) continue;
        const cost = Math.abs(newGap) + (copyTrust(c) - copyTrust(alt)) * 0.8 + (alt.player === c.player ? -0.05 : 0.05);
        if (!best || cost < best.cost) best = { i, alt, cost };
      }
    });
    if (!best) break;
    const was = legs[best.i];
    const verdict = pkey(was.copySpot.player) === pkey(best.alt.player) ? `changed from ${was.copySpot.thr}+` : `in place of ${was.copySpot.player} ${was.copySpot.thr ? `${was.copySpot.thr}+ ` : ""}${was.copySpot.stat}`;
    legs[best.i] = { ...best.alt, copySpot: was.copySpot, verdict };
  }
  const count = (k) => legs.filter((c) => (k === "keep" ? c.kept : k === "lower" ? !c.kept && pkey(c.player) === pkey(c.copySpot.player) : !c.kept && pkey(c.player) !== pkey(c.copySpot.player))).length;
  return { legs, dec: total(), kept: count("keep"), lowered: count("lower"), swapped: count("swap"), fixed: true };
}

function copyTickets(shape, pool) {
  const out = [];
  const avoid = new Set();
  for (let n = 0; n < COPY_TICKETS; n++) {
    const t = copyTicket(shape, pool, avoid);
    if (!t || t.legs.length < shape.legs.length) break; // same number of legs or nothing
    out.push(t);
    // the next copy uses mostly other players
    t.legs.forEach((c) => { avoid.add(c.id); avoid.add(c.player); });
  }
  return out;
}

// ---- screen ----
function copyIntro(msg = "") {
  return `${sportChips()}
    <div class="drop-zone" id="copy-drop">
      <p><b>Drop your FanDuel ticket here</b></p>
      <p class="note">Screenshots of the whole ticket (two is fine for a long one). The app reads them on your phone, then builds new tickets the same shape with different players: same number of legs, same kind of leg in each spot, same-game blocks kept together, and total odds close to yours.</p>
      <label class="btn primary">📸 Choose screenshots<input id="copy-file" type="file" accept="image/*" multiple hidden></label>
    </div>
    <p id="copy-msg" class="status">${msg}</p>`;
}

function shapeHtml(shape, t) {
  const blocks = new Set(shape.legs.filter((l) => l.group).map((l) => l.group)).size;
  return `<div class="auto">
    <div class="auto-head"><b>Your ticket · ${shape.legs.length} legs${blocks ? ` · ${blocks} same-game block${blocks > 1 ? "s" : ""}` : ""}</b>
      <span class="muted">${american(shape.target)}${t.payout ? ` · ${money(t.stake || shape.stake)} → ${money(t.payout)}` : ""}</span></div>
    ${shape.legs.map((l) => `<div class="alt-leg"><b>${l.player}</b> ${l.thr ? `${l.thr}+ ${l.stat}` : l.yes ? l.stat : `${l.side} ${l.line} ${l.stat}`}
      <span class="leg-odds">${l.group ? "SGP" : l.odds ? (l.odds > 0 ? `+${l.odds}` : l.odds) : "?"}</span>
      <small class="muted">${l.game ? ` · ${l.game}` : ""}</small></div>`).join("")}
    <p class="note">Wrong or missing a leg? Add another screenshot that shows it.</p>
  </div>`;
}

function copyLeg(c) {
  const name = c.yes ? c.stat : c.thr ? `${c.thr}+ ${c.stat}` : `Over ${c.line} ${c.stat}`;
  const time = c.date ? new Date(c.date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  const form = c.l10Hits != null ? `last 10: ${c.l10Hits}/${c.l10n}` : c.l5 ? `last 5: ${c.l5}` : "";
  const swap = c.kept ? " · ✅ kept" : c.verdict ? ` · 🔁 ${c.verdict}`
    : c.copySpot && !sameStat(c.statKey, c.copySpot.statKey) ? ` · in place of ${c.copySpot.thr ? `${c.copySpot.thr}+ ` : ""}${c.copySpot.stat}` : "";
  return `<div class="alt-leg"><b>${c.player}</b> <span class="muted">(${c.team})</span> ${name} <span class="leg-odds">${c.kept && c.copySpot?.group ? "SGP" : `${c.source === "estimated" ? "~" : ""}${c.odds}`}</span>
    <small class="muted"> · ${c.away && c.home ? `${c.away} @ ${c.home}` : c.gameName || ""}${time ? ` ${time}` : ""}${form ? ` · ${form}` : ""}${c.matchup ? " · 🔥 soft D" : ""}${GAME_WX?.[c.gameId] ? ` · ${GAME_WX[c.gameId]}` : ""}${swap}</small></div>`;
}

function renderCopies(shape, ticket, copies, cands, fixed) {
  sheet.copies = fixed ? [fixed, ...copies] : copies;
  const stake = ticket.stake || slip.stake;
  const groupsOf = (t) => {
    const out = [];
    const seen = {};
    t.legs.forEach((c) => {
      const g = c.copySpot?.group;
      if (g) { if (!seen[g]) out.push((seen[g] = { sgp: true, legs: [] })); seen[g].legs.push(c); }
      else out.push({ legs: [c] });
    });
    return out;
  };
  const card = (t, i, title) => `
      <div class="auto">
        <div class="auto-head"><b>${title}</b><span class="muted">~${american(t.dec)} · ${money(stake)} → ~${money(stake * t.dec)}</span></div>
        ${Math.abs(Math.log(t.dec / shape.target)) > 0.25 ? `<p class="note">⚠️ Closest it could get to ${american(shape.target)} with the lines posted so far. More props usually post closer to tip-off.</p>` : ""}
        ${t.fixed ? `<p class="note">✅ ${t.kept} kept · 🔁 ${t.lowered} adjusted · 🔄 ${t.swapped} replaced. Kept legs use your ticket's prices.</p>` : ""}
        ${groupsOf(t).map((g) => g.sgp
          ? `<div class="plus-block"><div class="muted"><small>Same-game block</small></div>${g.legs.map(copyLeg).join("")}</div>`
          : copyLeg(g.legs[0])).join("")}
        <button class="btn primary" data-copy-use="${i}">Add to slip</button>
      </div>`;
  const off = fixed ? 1 : 0;
  $("sheet-body").innerHTML = `${copyIntro()}${shapeHtml(shape, ticket)}
    ${fixed ? `<h3>🛠 Your ticket, fixed</h3>${card(fixed, 0, `${fixed.legs.length} legs`)}` : ""}
    <h3>🆕 All new players</h3>
    ${copies.length ? copies.map((t, i) => card(t, i + off, `Copy #${i + 1} · ${t.legs.length} legs`)).join("")
      : `<p class="status">Not enough lines posted on this day to copy it (${cands} picks found). Props often post a few hours before the first game; try again later, or turn on more sports above.</p>`}
    <p class="note">Payout is straight math from each leg's price. FanDuel prices same-game blocks its own way, so the real total can come out a bit lower. Prices with ~ are estimates. Every leg is from the app's picks for today (most cleared their line in 8+ of the last 10).</p>`;
}

async function runCopy(files) {
  const msg = (t) => { const el = $("copy-msg"); if (el) el.textContent = t; };
  try {
    msg("Loading the reader (first time takes a few seconds)…");
    const T = await loadOcr();
    const parts = [];
    for (let i = 0; i < files.length; i++) {
      msg(`Reading screenshot ${i + 1} of ${files.length}…`);
      const { data } = await T.recognize(files[i], "eng");
      parts.push(parseTicket(data?.text || ""));
    }
    const ticket = mergeTickets(parts);
    if (ticket.legs.length < 2) return msg("Couldn't find the legs in that screenshot. Use one from FanDuel's bet slip or My Bets that shows each player and his line.");
    sheet.copyTicket = ticket;
    await buildCopies();
  } catch (err) {
    msg(`Couldn't read it (${err.message}).`);
  }
}

async function buildCopies() {
  const ticket = sheet.copyTicket;
  const shape = ticketShape(ticket);
  const say = (t) => { const el = $("copy-msg"); if (el) el.textContent = t; };
  say(`Found ${shape.legs.length} legs at ${american(shape.target)}. Finding today's picks…`);
  const r = await sportsCandidates(say);
  if (!r) return;
  const pool = copyPool(r.all, ticket);
  const fixed = fixTicket(shape, copyPool(r.all, ticket, true));
  renderCopies(shape, ticket, copyTickets(shape, pool), pool.length, fixed.legs.length ? fixed : null);
}

async function openCopy() {
  sheet.game = null;
  sheet.reopen = () => (sheet.copyTicket ? buildCopies() : openCopy());
  $("sheet-back").hidden = true;
  $("sheet-title").textContent = "📸 Copy a parlay";
  openSheet();
  $("sheet-body").innerHTML = copyIntro("");
}

$("copy").addEventListener("click", () => { sheet.copyTicket = null; openCopy(); });

$("sheet-body").addEventListener("change", (e) => {
  if (e.target.id === "copy-file" && e.target.files?.length) runCopy([...e.target.files]);
});

// Drag and drop (computer) and paste (a copied screenshot) work too.
$("sheet-body").addEventListener("dragover", (e) => {
  if (!e.target.closest("#copy-drop")) return;
  e.preventDefault();
  e.target.closest("#copy-drop").classList.add("over");
});
$("sheet-body").addEventListener("dragleave", (e) => e.target.closest("#copy-drop")?.classList.remove("over"));
$("sheet-body").addEventListener("drop", (e) => {
  if (!e.target.closest("#copy-drop")) return;
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) runCopy(files);
});
document.addEventListener("paste", (e) => {
  if (!$("copy-drop")) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) runCopy(files);
});

$("sheet-body").addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy-use]");
  if (!b || !sheet.copies) return;
  const t = sheet.copies[+b.dataset.copyUse];
  for (const c of t?.legs || []) {
    if (slip.legs.some((x) => x.id === c.id)) continue;
    const { id, player, playerId, team, opp, gameId, date, stat, gradeKey, statKey, source, league, side, line, l5, season, thr, yes } = c;
    const odds = c.kept && c.copySpot?.group ? american(c.dec) : c.odds; // a kept same-game leg: its share of the block's price
    slip.legs.push({ id, player, playerId, team, opp, gameId, date, stat, gradeKey, statKey, source, league, side, line, odds, est: null, l5, season, thr: yes ? undefined : thr, yes: !!yes, group: t.fixed ? "Fixed ticket" : "Copied ticket", on: true });
  }
  persist();
  b.textContent = "Added ✓";
  b.classList.remove("primary");
});
