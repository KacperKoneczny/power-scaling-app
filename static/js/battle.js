// The battle page: the form, the versus splash while the AI decides, and the result reveal.
// Every piece of text from the AI or the server goes in with textContent, never innerHTML,
// so a reply can't add HTML or scripts to the page.
"use strict";

(function () {
  const STATS = [
    ["strength", "Strength"],
    ["speed", "Speed"],
    ["durability", "Durability"],
    ["intelligence", "Intelligence"],
    ["abilities", "Abilities"],
  ];
  const SPLASH_LINES = [
    "Checking the wikis…",
    "Analysing the combatants…",
    "Checking canon feats…",
    "Calculating speed and strength…",
    "Looking for weaknesses…",
    "Writing the fight…",
    "Reaching a verdict…",
  ];
  const REVEAL_GAP_MS = 700; // Pause between each part of the result.
  // The only sites a source link may point to. The server builds the links, and this check
  // makes sure nothing else, such as a javascript: link, ever becomes clickable.
  const SOURCE_SITES = ["https://vsbattles.fandom.com/wiki/", "https://en.wikipedia.org/wiki/"];
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const SVG_NS = "http://www.w3.org/2000/svg";
  // Radar chart geometry, in the units of the SVG's viewBox (340 x 310).
  const RADAR = { cx: 170, cy: 160, r: 100, labelR: 126, rings: [20, 40, 60, 80, 100] };

  const $ = (id) => document.getElementById(id);
  const form = $("battle-form");
  const inputA = $("fighter-a");
  const inputB = $("fighter-b");
  const fightBtn = $("fight-btn");
  const againBtn = $("again-btn");
  const randomBtn = $("random-btn");
  const errorBox = $("error");
  const loading = $("loading");
  const result = $("result");
  const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
  const matchups = JSON.parse($("matchups-data").textContent);

  let busy = false;
  let lastMatchup = null; // The names behind the result on screen, for Fight again.
  let timers = [];

  // ---------- Form ----------

  // The same clean-up the server does: trim and collapse repeated spaces.
  const cleanName = (value) => value.split(/\s+/).filter(Boolean).join(" ");


  randomBtn.addEventListener("click", () => {
    if (!matchups.length) return;
    const current = cleanName(inputA.value) + "\n" + cleanName(inputB.value);
    let pick;
    do {
      pick = matchups[Math.floor(Math.random() * matchups.length)];
    } while (matchups.length > 1 && pick.join("\n") === current);
    [inputA.value, inputB.value] = pick;
    hideError();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const a = cleanName(inputA.value);
    const b = cleanName(inputB.value);
    if (!a || !b) {
      showError(!a ? "Enter a name for Fighter A." : "Enter a name for Fighter B.");
      (!a ? inputA : inputB).focus();
      return;
    }
    fight(a, b, false);
  });

  againBtn.addEventListener("click", () => {
    if (!lastMatchup) return;
    [inputA.value, inputB.value] = [lastMatchup.a, lastMatchup.b];
    fight(lastMatchup.a, lastMatchup.b, true);
  });

  // ---------- Fighting ----------

  async function fight(a, b, fresh) {
    if (busy) return; // A double click mustn't spend two requests.
    setBusy(true);
    hideError();
    clearTimers();
    result.hidden = true;
    startSplash(a, b);

    let reply = null;
    try {
      const resp = await fetch("/api/battle", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ a, b, fresh }),
        credentials: "same-origin",
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.result) {
        const message = data && typeof data.error === "string" ? data.error
          : `Something went wrong (error ${resp.status}). Try again.`;
        throw new Error(message);
      }
      reply = data;
    } catch (err) {
      stopSplash();
      // fetch itself throws a TypeError when the server can't be reached.
      showError(err instanceof TypeError
        ? "Couldn't reach the app. Check that python main.py is still running."
        : err.message);
      setBusy(false);
      return;
    }

    stopSplash();
    try {
      lastMatchup = { a, b };
      showResult(reply);
    } catch (err) {
      console.error(err);
      result.hidden = true;
      showError("The result couldn't be shown. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function setBusy(value) {
    busy = value;
    for (const btn of [fightBtn, againBtn, randomBtn]) btn.disabled = value;
    fightBtn.textContent = value ? "Fighting…" : "Fight!";
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function hideError() {
    errorBox.hidden = true;
    errorBox.textContent = "";
  }

  function later(fn, ms) {
    timers.push(setTimeout(fn, ms));
  }

  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
  }

  // ---------- Versus splash ----------

  let splashClock = null;

  function startSplash(a, b) {
    $("splash-a").textContent = a;
    $("splash-b").textContent = b;
    $("splash-line").textContent = SPLASH_LINES[0];
    $("splash-seconds").textContent = "0";
    loading.hidden = false;
    // Restart the slide-in animation each fight.
    loading.classList.remove("play");
    void loading.offsetWidth;
    loading.classList.add("play");
    loading.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });

    const started = Date.now();
    splashClock = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      $("splash-seconds").textContent = String(seconds);
      const line = SPLASH_LINES[Math.min(Math.floor(seconds / 6), SPLASH_LINES.length - 1)];
      $("splash-line").textContent = line;
    }, 1000);
  }

  function stopSplash() {
    clearInterval(splashClock);
    loading.hidden = true;
    loading.classList.remove("play");
  }

  // ---------- Result ----------

  function showResult(data) {
    const r = data.result;
    fillCard($("card-a"), r.fighter_a);
    fillCard($("card-b"), r.fighter_b);
    fillSource($("card-a"), r.sources, "a");
    fillSource($("card-b"), r.sources, "b");
    fillStats(r);
    fillFight(r.fight);
    fillVerdict(r);
    fillMeta(data);

    const steps = result.querySelectorAll(".reveal");
    steps.forEach((el) => el.classList.remove("shown"));
    result.querySelectorAll(".bar-fill").forEach((bar) => { bar.style.width = "0"; });
    $("radar").classList.remove("grown");
    $("odds-fill-a").style.width = "50%";
    $("odds-fill-b").style.width = "50%";
    result.hidden = false;
    $("result-heading").focus({ preventScroll: true });
    result.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });

    // Reveal the cards, then the stats, then the fight, then the verdict.
    const gap = reducedMotion ? 0 : REVEAL_GAP_MS;
    for (const step of [1, 2, 3, 4]) {
      later(() => {
        result.querySelectorAll(`.reveal[data-step="${step}"]`)
          .forEach((el) => el.classList.add("shown"));
        if (step === 2) growBars();
        if (step === 4) growOdds();
      }, (step - 1) * gap);
    }
  }

  function fillList(list, items) {
    list.replaceChildren();
    for (const item of items) {
      const li = document.createElement("li");
      li.textContent = item;
      list.append(li);
    }
  }

  // Up to two initials for the round badge on each card, like "SG" for "Satoru Gojo".
  function initials(name) {
    const words = name.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    const letters = words.slice(0, 2).map((w) => w.match(/[\p{L}\p{N}]/u)[0].toUpperCase());
    return letters.join("") || "?";
  }

  function fillCard(card, fighter) {
    card.querySelector(".avatar").textContent = initials(fighter.name);
    card.querySelector(".card-name").textContent = fighter.name;
    card.querySelector(".card-version").textContent = fighter.version;
    card.querySelector(".card-summary").textContent = fighter.summary;
    fillList(card.querySelector(".card-feats"), fighter.feats.length ? fighter.feats : ["None on record"]);
    fillList(card.querySelector(".card-weaknesses"),
      fighter.weaknesses.length ? fighter.weaknesses : ["None on record"]);
  }

  function fillSource(card, sources, side) {
    const line = card.querySelector(".card-source");
    line.replaceChildren();
    if (!sources || typeof sources !== "object") {
      line.hidden = true; // Saved before wiki lookups existed.
      return;
    }
    const source = sources[side];
    const url = source && typeof source.url === "string" ? source.url : "";
    if (SOURCE_SITES.some((site) => url.startsWith(site))) {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = `${source.site}: ${source.title}`;
      line.append("Source: ", link);
    } else {
      line.textContent = "No wiki page found. This profile is from the AI's own knowledge.";
    }
    line.hidden = false;
  }

  const statValue = (value) => Math.max(0, Math.min(100, Math.round(Number(value)) || 0));

  function fillStats(r) {
    $("legend-a").textContent = r.fighter_a.name;
    $("legend-b").textContent = r.fighter_b.name;
    $("table-name-a").textContent = r.fighter_a.name;
    $("table-name-b").textContent = r.fighter_b.name;
    const values = STATS.map(([key, label]) => ({
      label, a: statValue(r.stats.a[key]), b: statValue(r.stats.b[key]),
    }));

    // The head-to-head table: each stat's numbers either side of its name, the higher one
    // marked, and a bar under each side.
    const rows = $("stat-rows");
    rows.replaceChildren();
    let winsA = 0;
    let winsB = 0;
    for (const { label, a, b } of values) {
      if (a > b) winsA += 1;
      if (b > a) winsB += 1;
      const main = el("div", "stat-main");
      main.append(
        statCell(a, "side-a", a > b),
        el("span", "stat-label", label),
        statCell(b, "side-b", b > a),
      );
      const bars = el("div", "stat-bars");
      bars.append(statBar(a, "side-a", a > b), statBar(b, "side-b", b > a));
      const row = el("div", "stat-row");
      row.append(main, bars);
      rows.append(row);
    }
    fillScore(r, winsA, winsB);
    drawRadar(values);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // "Goku leads 3 of 5 stats", in the leader's colour.
  function fillScore(r, winsA, winsB) {
    const score = $("stat-score");
    score.replaceChildren();
    score.classList.remove("side-a", "side-b");
    if (winsA === winsB) {
      score.textContent = `Level on stats, ${winsA} each`;
      return;
    }
    const aLeads = winsA > winsB;
    score.classList.add(aLeads ? "side-a" : "side-b");
    const name = document.createElement("b");
    name.textContent = aLeads ? r.fighter_a.name : r.fighter_b.name;
    score.append(name, ` leads ${Math.max(winsA, winsB)} of ${STATS.length} stats`);
  }

  function statCell(value, side, higher) {
    const cell = el("span", `stat-cell ${side}${higher ? " higher" : ""}`);
    cell.append(el("span", "stat-number", String(value)));
    return cell;
  }

  function statBar(value, side, higher) {
    const track = el("span", `bar ${side}${higher ? " higher" : ""}`);
    const fill = el("span", "bar-fill");
    fill.dataset.value = String(value);
    track.append(fill);
    return track;
  }

  // ---------- Radar chart ----------

  function svg(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    return node;
  }

  // The point for axis i at a value from 0 to 100. Axis 0 points straight up.
  function radarPoint(i, value, radius = RADAR.r) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / STATS.length;
    const dist = (radius * value) / 100;
    return [RADAR.cx + dist * Math.cos(angle), RADAR.cy + dist * Math.sin(angle)];
  }

  const pointList = (points) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  function drawRadar(values) {
    const chart = $("radar");
    // Keep the <title>, replace the drawing.
    chart.querySelectorAll(":scope > :not(title)").forEach((node) => node.remove());

    const grid = svg("g", { class: "grid" });
    RADAR.rings.forEach((ring, idx) => {
      const pts = STATS.map((_, i) => radarPoint(i, ring));
      grid.append(svg("polygon", {
        class: idx === RADAR.rings.length - 1 ? "ring outer" : "ring", points: pointList(pts),
      }));
    });
    STATS.forEach((_, i) => {
      const [x, y] = radarPoint(i, 100);
      grid.append(svg("line", { class: "spoke", x1: RADAR.cx, y1: RADAR.cy, x2: x, y2: y }));
    });
    chart.append(grid);

    for (const side of ["a", "b"]) {
      const shape = svg("g", { class: `shape ${side}` });
      shape.style.transformOrigin = `${RADAR.cx}px ${RADAR.cy}px`;
      const pts = values.map((v, i) => radarPoint(i, v[side]));
      shape.append(svg("polygon", { class: "area", points: pointList(pts) }));
      for (const [x, y] of pts) shape.append(svg("circle", { class: "pt", cx: x, cy: y, r: 3.5 }));
      chart.append(shape);
    }

    // Axis names with both values underneath, e.g. "STRENGTH" over "88 · 95".
    values.forEach((v, i) => {
      const [x, y] = radarPoint(i, 100, RADAR.labelR);
      const anchor = Math.abs(x - RADAR.cx) < 8 ? "middle" : x > RADAR.cx ? "start" : "end";
      const top = i === 0 ? y - 14 : y;
      const label = svg("text", { class: "axis-label", x, y: top, "text-anchor": anchor });
      label.textContent = v.label;
      const nums = svg("text", { class: "axis-values", x, y: top + 14, "text-anchor": anchor });
      const a = svg("tspan", { class: "val-a" });
      a.textContent = String(v.a);
      const sep = svg("tspan", { class: "val-sep" });
      sep.textContent = " · ";
      const b = svg("tspan", { class: "val-b" });
      b.textContent = String(v.b);
      nums.append(a, sep, b);
      chart.append(label, nums);
    });
  }

  function growBars() {
    for (const fill of result.querySelectorAll(".bar-fill")) {
      fill.style.width = `${fill.dataset.value}%`;
    }
    $("radar").classList.add("grown");
  }

  function fillFight(text) {
    const box = $("fight-text");
    box.replaceChildren();
    for (const para of text.split(/\n\s*\n/)) {
      const clean = para.trim();
      if (!clean) continue;
      const p = document.createElement("p");
      p.textContent = clean;
      box.append(p);
    }
  }

  function fillVerdict(r) {
    const verdict = $("verdict");
    const name = $("verdict-name");
    const wins = $("verdict-wins");
    verdict.classList.remove("side-a", "side-b", "is-draw");
    if (r.winner === "draw") {
      verdict.classList.add("is-draw");
      name.textContent = "DRAW";
      wins.textContent = "";
      $("verdict-confidence").textContent = "";
      $("odds").hidden = true;
      $("verdict-draw").textContent = r.draw_reason || "";
      $("verdict-draw").hidden = false;
      $("verdict-factors-wrap").hidden = !r.deciding_factors.length;
    } else {
      const winner = r.winner === "a" ? r.fighter_a : r.fighter_b;
      verdict.classList.add(r.winner === "a" ? "side-a" : "side-b");
      name.textContent = winner.name;
      wins.textContent = "WINS";
      const confidence = statValue(r.confidence);
      $("verdict-confidence").textContent = `${confidence}% confidence`;
      // The bar splits 100 between the two: the winner gets the AI's confidence.
      const shareA = r.winner === "a" ? confidence : 100 - confidence;
      $("odds-a").textContent = `${shareA}%`;
      $("odds-b").textContent = `${100 - shareA}%`;
      $("odds").dataset.shareA = String(shareA);
      $("odds").hidden = false;
      $("verdict-draw").hidden = true;
      $("verdict-draw").textContent = "";
      $("verdict-factors-wrap").hidden = false;
    }
    fillList($("verdict-factors"), r.deciding_factors);
    $("closing-line").textContent = r.closing_line;
  }

  function growOdds() {
    const odds = $("odds");
    if (odds.hidden) return;
    const shareA = Number(odds.dataset.shareA);
    $("odds-fill-a").style.width = `${shareA}%`;
    $("odds-fill-b").style.width = `${100 - shareA}%`;
  }

  function fillMeta(data) {
    const model = typeof data.model === "string" ? data.model : "unknown model";
    let when = "";
    const saved = new Date(data.saved_at);
    if (!Number.isNaN(saved.getTime())) when = saved.toLocaleString();
    $("result-meta").textContent = data.cached
      ? `Saved result from ${when || "earlier"}, decided by ${model}. Fight again asks the AI for a new one.`
      : `Decided just now by ${model}.`;
  }
})();
