// All-sports slates: Auto parlays, Hottest 10 and the Bank builder pull picks from every
// sport turned on with the chips (NBA, NCAAB, NFL, NCAAF, NHL), for the day shown on the board.
// Same-game parlays stay one game at a time.
// Shares globals from the other scripts (state, sheet, $, LEAGUES, SITE, getJSON, ymd,
// loadRanks, parseGame, buildCandidates, loadPref, savePref).

const SPORTS_TTL = 10 * 60 * 1000;

function sportsOn() {
  const saved = loadPref("sports", loadPref("bankLeagues", ""));
  const keys = saved ? saved.split(",").filter((k) => LEAGUES[k]) : [];
  return keys.length ? keys : Object.keys(LEAGUES);
}

// Tapping a sport switches to just that sport; "All" turns every sport on.
function sportChips() {
  const on = sportsOn();
  const all = on.length === Object.keys(LEAGUES).length;
  return `<div class="chips"><button type="button" class="chip ${all ? "on" : ""}" data-sport="all">All</button>${Object.entries(LEAGUES).map(([k, lg]) =>
    `<button type="button" class="chip ${!all && on.includes(k) ? "on" : ""}" data-sport="${k}">${lg.label}</button>`).join("")}</div>${typeof oddsErrorNote === "function" ? oddsErrorNote() : ""}`;
}

// Loading messages under the chips. Only the message text changes, so the chips stay the same
// buttons while a sport loads (re-drawing them every message made taps on iPhone get lost).
function chipStatus(msg) {
  const body = $("sheet-body");
  const st = body.querySelector(":scope > p.status");
  if (body.querySelector(":scope > .chips") && st && body.children.length <= 3) {
    st.textContent = msg;
    markChips();
    return;
  }
  body.innerHTML = `${sportChips()}<p class="status">${msg}</p>`;
}

// Light up the chips for the sports that are on, without re-drawing them.
function markChips() {
  const on = sportsOn();
  const all = on.length === Object.keys(LEAGUES).length;
  document.querySelectorAll("#sheet-body [data-sport]").forEach((c) => {
    c.classList.toggle("on", c.dataset.sport === "all" ? all : !all && on.includes(c.dataset.sport));
  });
}

// The scorers read state.league/state.games, so only one sport is swapped in at a time,
// even when a new run starts (a chip tap) before the old one finished.
let leagueLock = Promise.resolve();
function withLeagueLock(fn) {
  const run = leagueLock.then(fn, fn);
  leagueLock = run.catch(() => {});
  return run;
}

// Score one league's slate for the board's day. The scoring code reads state.league and
// state.games, so swap them in for the run and put the board's back afterwards.
async function leagueCandidates(key, progress) {
  const lg = LEAGUES[key];
  const cacheKey = `${key}.${ymd(state.date)}`;
  sheet.sportCache ||= {};
  const hit = sheet.sportCache[cacheKey];
  if (hit && Date.now() - hit.at < SPORTS_TTL) return hit;
  return withLeagueLock(async () => {
  const again = sheet.sportCache[cacheKey];
  if (again && Date.now() - again.at < SPORTS_TTL) return again;
  const keep = { league: state.league, games: state.games };
  try {
    state.league = key;
    const [board, ranks] = await Promise.all([
      getJSON(`${SITE}${lg.path}/scoreboard?dates=${ymd(state.date)}${lg.query}`),
      loadRanks(key).catch(() => state.ranks[key] || {}),
    ]);
    state.ranks[key] = ranks;
    state.games = (board.events || []).map((ev) => parseGame(ev, ranks));
    const pre = state.games.filter((g) => g.state === "pre").length;
    const cands = pre ? await buildCandidates((msg) => progress(`${lg.label}: ${msg}`)) : [];
    const names = Object.fromEntries(state.games.map((g) => [g.id, `${g.away.full || g.away.name} @ ${g.home.full || g.home.name}`]));
    cands.forEach((c) => { c.sport = lg.label; c.gameName = names[c.gameId] || ""; });
    sheet.sportCache[cacheKey] = { at: Date.now(), pre, cands };
    return sheet.sportCache[cacheKey];
  } finally {
    state.league = keep.league;
    state.games = keep.games;
  }
  });
}

// Every sport that's on, one after another (they share state.league while scoring).
// Returns null if another run started meanwhile.
async function sportsCandidates(progress) {
  const token = (sheet.sportsToken = (sheet.sportsToken || 0) + 1);
  let all = [];
  let games = 0;
  const failed = [];
  const say = (msg) => { if (token === sheet.sportsToken) progress(msg); }; // an old run stays quiet
  for (const key of sportsOn()) {
    try {
      const r = await leagueCandidates(key, say);
      all = all.concat(r.cands);
      games += r.pre;
    } catch {
      failed.push(LEAGUES[key].label);
    }
    if (token !== sheet.sportsToken) return null;
  }
  return { all, games, failed, leagues: sportsOn() };
}

$("sheet-body").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-sport]");
  if (!chip) return;
  const k = chip.dataset.sport;
  savePref("sports", k === "all" ? Object.keys(LEAGUES).join(",") : k);
  sheet.sportsToken = (sheet.sportsToken || 0) + 1; // stop the run that was loading
  sheet.liveToken = (sheet.liveToken || 0) + 1;
  markChips(); // show the switch right away
  sheet.reopen?.();
});
