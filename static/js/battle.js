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
    for (const card of result.querySelectorAll(".card")) card.classList.remove("is-winner", "is-loser");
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
        if (step === 4) markWinner(r.winner);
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

  function fillCard(card, fighter) {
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
    const rows = $("stat-rows");
    rows.replaceChildren();
    for (const [key, label] of STATS) {
      const a = statValue(r.stats.a[key]);
      const b = statValue(r.stats.b[key]);
      const row = document.createElement("div");
      row.className = "stat-row";
      row.append(
        statNumber(a, "side-a", a > b),
        statBar(a, "side-a"),
        Object.assign(document.createElement("span"), { className: "stat-label", textContent: label }),
        statBar(b, "side-b"),
        statNumber(b, "side-b", b > a),
      );
      rows.append(row);
    }
  }

  function statNumber(value, side, higher) {
    const span = document.createElement("span");
    span.className = `stat-number ${side}${higher ? " higher" : ""}`;
    span.textContent = String(value);
    return span;
  }

  function statBar(value, side) {
    const track = document.createElement("span");
    track.className = `bar ${side}`;
    const fill = document.createElement("span");
    fill.className = "bar-fill";
    fill.dataset.value = String(value);
    track.append(fill);
    return track;
  }

  function growBars() {
    for (const fill of result.querySelectorAll(".bar-fill")) {
      fill.style.width = `${fill.dataset.value}%`;
    }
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
      $("verdict-draw").textContent = r.draw_reason || "";
      $("verdict-draw").hidden = false;
      $("verdict-factors-wrap").hidden = !r.deciding_factors.length;
    } else {
      const winner = r.winner === "a" ? r.fighter_a : r.fighter_b;
      verdict.classList.add(r.winner === "a" ? "side-a" : "side-b");
      name.textContent = winner.name;
      wins.textContent = "WINS";
      $("verdict-confidence").textContent = `${statValue(r.confidence)}% confidence`;
      $("verdict-draw").hidden = true;
      $("verdict-draw").textContent = "";
      $("verdict-factors-wrap").hidden = false;
    }
    fillList($("verdict-factors"), r.deciding_factors);
    $("closing-line").textContent = r.closing_line;
  }

  function markWinner(winner) {
    if (winner === "draw") return;
    $("card-a").classList.add(winner === "a" ? "is-winner" : "is-loser");
    $("card-b").classList.add(winner === "b" ? "is-winner" : "is-loser");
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
