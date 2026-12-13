// Parc Fermé UI: reads the published gold snapshot in ui/data/ and renders one race at a time.
// No backend: everything comes from 4 static JSON files.

const DATA_DIR = "data";

// Tyre-sidewall convention; validated on the panel surface (see css header). Letters + shapes are the
// secondary encoding, so identity never relies on colour alone.
const COMPOUNDS = {
  SOFT:         { color: "#ff3b3b", letter: "S", symbol: "circle",    label: "Soft",         text: "#0b0c0f" },
  MEDIUM:       { color: "#ffd12e", letter: "M", symbol: "rect",      label: "Medium",       text: "#0b0c0f" },
  HARD:         { color: "#e6e6e6", letter: "H", symbol: "diamond",   label: "Hard",         text: "#0b0c0f" },
  INTERMEDIATE: { color: "#2ecc71", letter: "I", symbol: "triangle",  label: "Intermediate", text: "#0b0c0f" },
  WET:          { color: "#3b8bff", letter: "W", symbol: "pin",       label: "Wet",          text: "#0b0c0f" },
  UNKNOWN:      { color: "#6b717c", letter: "?", symbol: "roundRect", label: "Unknown",      text: "#f2f3f5" },
};

// Fallback when the export has no team_colour column (identity bars only, never text colour).
const TEAM_COLOURS = {
  "Red Bull Racing": "#3671C6", "Ferrari": "#E8002D", "Mercedes": "#27F4D2", "McLaren": "#FF8000",
  "Aston Martin": "#229971", "Alpine": "#FF87BC", "Williams": "#64C4FF", "RB": "#6692FF",
  "Kick Sauber": "#52E252", "Haas F1 Team": "#B6BABD",
};

const COUNTRY_CODES = {
  "Bahrain": "BHR", "Saudi Arabia": "KSA", "Australia": "AUS", "Japan": "JPN", "China": "CHN",
  "United States": "USA", "Italy": "ITA", "Monaco": "MON", "Canada": "CAN", "Spain": "ESP",
  "Austria": "AUT", "United Kingdom": "GBR", "Hungary": "HUN", "Belgium": "BEL", "Netherlands": "NED",
  "Azerbaijan": "AZE", "Singapore": "SGP", "Mexico": "MEX", "Brazil": "BRA", "Qatar": "QAT",
  "United Arab Emirates": "UAE",
};

const T = {
  ink: "#f2f3f5", ink2: "#9aa0aa", ink3: "#6b717c",
  panel: "#13151a", panel2: "#191c22", line: "#262a32", line2: "#323741",
  red: "#ff2a2a", gain: "#2ecc71", loss: "#ff4d4d", flat: "#6b717c",
  display: '"Barlow Condensed", "Arial Narrow", sans-serif',
  body: '"Barlow", system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, monospace',
};

const state = {
  sessions: [], summary: [], stints: [], index: 0,
  focus: null,                 // driver_number or null
  race: null,                  // { session, drivers, stints, byNumber, fastestNo }
  charts: {},
};

// ---------------------------------------------------------------- helpers
const $ = (id) => document.getElementById(id);

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtLap(s) {
  if (s == null || Number.isNaN(s)) return "–";
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
}
function fmtDeg(v) {
  if (v == null) return "–";
  return `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(3)} s/lap`;
}
function fmtDelta(n) {
  if (n == null) return { text: "–", cls: "flat" };
  if (n > 0) return { text: `▲${n}`, cls: "up" };
  if (n < 0) return { text: `▼${Math.abs(n)}`, cls: "down" };
  return { text: "–", cls: "flat" };
}
function fmtDate(iso) {
  const d = new Date(/[Z+]/.test(iso.slice(10)) ? iso : `${iso}Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
function median(values) {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
// OpenF1 writes surnames in capitals ("Max VERSTAPPEN", "ZHOU Guanyu")
function surname(full) {
  const parts = String(full ?? "").split(" ");
  return parts.find((p) => p.length > 1 && p === p.toUpperCase()) ?? parts.at(-1) ?? "";
}
const teamColour = (row) => (row?.team_colour ? `#${String(row.team_colour).replace("#", "")}` : TEAM_COLOURS[row?.team_name] ?? "#6b717c");
const pitStops = (row) => row.pit_stops ?? row.pit_stop ?? 0;
const compoundKey = (name) => (COMPOUNDS[name] ? name : "UNKNOWN");
const compoundOf = (name) => COMPOUNDS[compoundKey(name)];

function el(tag, opts = {}, children = []) {
  const node = document.createElement(tag);
  if (opts.text != null) node.textContent = opts.text;
  if (opts.className) node.className = opts.className;
  if (opts.style) Object.entries(opts.style).forEach(([k, v]) => node.style.setProperty(k, v));
  if (opts.attrs) Object.entries(opts.attrs).forEach(([k, v]) => node.setAttribute(k, v));
  children.forEach((c) => c && node.appendChild(c));
  return node;
}
function tyreToken(compound, small = false) {
  const c = compoundOf(compound);
  return el("span", {
    text: c.letter, className: small ? "tyre sm" : "tyre",
    style: { "--c": c.color }, attrs: { title: c.label, "aria-label": c.label },
  });
}

async function loadJson(name) {
  const res = await fetch(`${DATA_DIR}/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------- boot
async function init() {
  let manifest;
  try {
    const [sessions, summary, stints, man] = await Promise.all([
      loadJson("sessions.json"), loadJson("driver_race_summary.json"),
      loadJson("tyre_stint_performance.json"), loadJson("manifest.json"),
    ]);
    state.sessions = [...sessions].sort((a, b) => a.date_start.localeCompare(b.date_start));
    state.summary = summary;
    state.stints = stints;
    manifest = man;
  } catch (err) {
    showBanner(`Could not load race data (${err.message}). Serve the ui/ folder over HTTP, e.g. "python3 -m http.server" inside ui/.`);
    return;
  }

  const generated = new Date(manifest.generated_at);
  $("snapshot-pill").textContent = `SNAPSHOT ${generated.toISOString().slice(0, 10)}`;
  $("data-asof").textContent =
    `Season ${manifest.season} · ${manifest.files["sessions.json"]} races · ${manifest.files["driver_race_summary.json"]} driver results · ` +
    `${manifest.files["tyre_stint_performance.json"]} stints · generated ${generated.toUTCString()}`;
  checkPrecision();

  buildCalendar();
  buildCompoundKey();

  const opts = { renderer: "svg" };
  state.charts.slope = echarts.init($("chart-slope"), null, opts);
  state.charts.strategy = echarts.init($("chart-strategy"), null, opts);
  state.charts.deg = echarts.init($("chart-deg"), null, opts);
  ["slope", "strategy", "deg"].forEach((name) => {
    state.charts[name].on("click", (p) => {
      const n = p.data?.driverNumber ?? Number(p.seriesId);
      if (n) toggleFocus(n);
    });
  });

  window.addEventListener("resize", () => Object.values(state.charts).forEach((c) => c.resize()));
  window.addEventListener("hashchange", selectFromHash);
  $("prev-race").addEventListener("click", () => step(-1));
  $("next-race").addEventListener("click", () => step(1));
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "Escape") setFocus(null);
  });

  selectFromHash();
}

function showBanner(text) {
  const b = $("data-warning");
  b.hidden = false;
  b.textContent = text;
}

// The export must keep 3 decimals; whole-number pace and degradation means the snapshot is broken.
function checkPrecision() {
  const values = state.stints.flatMap((s) => [s.avg_stint_pace, s.deg_per_lap]).filter((v) => v != null);
  if (values.length && values.every(Number.isInteger)) {
    showBanner("Data snapshot has lost decimal precision: pace and degradation are whole numbers, so the tyre charts are flattened. Re-run the export with 3-decimal rounding.");
  }
}

// ---------------------------------------------------------------- navigation
function buildCalendar() {
  const list = $("calendar-list");
  state.sessions.forEach((s, i) => {
    const btn = el("button", { className: "cal-btn", attrs: { type: "button", "aria-current": "false" } }, [
      el("span", { text: `R${String(i + 1).padStart(2, "0")}`, className: "cal-round" }),
      el("span", { text: COUNTRY_CODES[s.country_name] ?? s.country_name.slice(0, 3).toUpperCase(), className: "cal-code" }),
      el("span", { text: s.circuit_short_name, className: "cal-name" }),
    ]);
    btn.addEventListener("click", () => { location.hash = `${s.session_key}${state.focus != null ? `-${state.focus}` : ""}`; });
    list.appendChild(el("li", {}, [btn]));
  });
}

function step(delta) {
  const next = state.index + delta;
  if (next >= 0 && next < state.sessions.length) {
    location.hash = `${state.sessions[next].session_key}${state.focus != null ? `-${state.focus}` : ""}`;
  }
}

// Hash format: #<session_key> or #<session_key>-<driver_number> (shareable driver focus)
function selectFromHash() {
  const [keyPart, driverPart] = location.hash.slice(1).split("-");
  const key = Number(keyPart);
  if (driverPart) state.focus = Number(driverPart);
  let idx = state.sessions.findIndex((s) => s.session_key === key);
  if (idx < 0) idx = state.sessions.length - 1;
  state.index = idx;
  loadRace();
}

// ---------------------------------------------------------------- race
function loadRace() {
  const session = state.sessions[state.index];
  const key = session.session_key;
  const drivers = state.summary
    .filter((r) => r.session_key === key)
    .sort((a, b) => (a.finish_position ?? 99) - (b.finish_position ?? 99));
  const stints = state.stints
    .filter((s) => s.session_key === key)
    .sort((a, b) => a.driver_number - b.driver_number || a.stint_number - b.stint_number);
  const byNumber = Object.fromEntries(drivers.map((d) => [d.driver_number, d]));
  const withLap = drivers.filter((d) => d.best_lap != null);
  const fastest = withLap.length ? withLap.reduce((a, b) => (b.best_lap < a.best_lap ? b : a)) : null;
  state.race = { session, drivers, stints, byNumber, fastestNo: fastest?.driver_number ?? null };

  if (state.focus != null && !byNumber[state.focus]) state.focus = null; // keep focus across races when possible

  // calendar
  document.querySelectorAll(".cal-btn").forEach((b, i) => b.setAttribute("aria-current", String(i === state.index)));
  document.querySelectorAll(".cal-btn")[state.index]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  $("prev-race").disabled = state.index === 0;
  $("next-race").disabled = state.index === state.sessions.length - 1;

  // hero
  const laps = Math.max(0, ...drivers.map((d) => d.laps_completed ?? 0));
  $("round-no").textContent = String(state.index + 1).padStart(2, "0");
  $("race-title").textContent = session.country_name;
  $("race-circuit").textContent = session.circuit_short_name;
  $("race-date").textContent = fmtDate(session.date_start);
  $("race-laps").textContent = `${laps} laps`;
  document.title = `${session.country_name} 2024 · Parc Fermé`;

  renderPodium();
  renderStats(fastest, laps);
  renderTower();
  renderCompoundReport();
  renderStintTable();
  renderFocusDependent(true);
}

function renderPodium() {
  const box = $("podium");
  box.replaceChildren();
  state.race.drivers.filter((d) => d.finish_position <= 3).forEach((d) => {
    const step = el("button", {
      className: `podium-step p${d.finish_position}`,
      style: { "--team": teamColour(d) },
      attrs: { type: "button", "aria-label": `P${d.finish_position} ${d.full_name}, focus driver` },
    }, [
      el("span", { text: `P${d.finish_position}`, className: "podium-pos" }),
      el("span", { text: d.name_acronym, className: "podium-acr" }),
      el("span", { text: d.team_name ?? "", className: "podium-name" }),
    ]);
    step.addEventListener("click", () => toggleFocus(d.driver_number));
    box.appendChild(step);
  });
}

function renderStats(fastest, laps) {
  const { drivers, stints } = state.race;

  $("stat-fastest").textContent = fastest ? fmtLap(fastest.best_lap) : "–";
  setNote("stat-fastest-note", fastest, fastest ? fastest.full_name : "");

  const mover = drivers.reduce((a, b) => ((b.positions_gained ?? -99) > (a.positions_gained ?? -99) ? b : a), drivers[0]);
  $("stat-mover").textContent = mover ? `${mover.name_acronym} ${fmtDelta(mover.positions_gained).text}` : "–";
  setNote("stat-mover-note", mover, mover ? `P${mover.start_position} → P${mover.finish_position}` : "");

  const total = drivers.reduce((sum, d) => sum + pitStops(d), 0);
  const counts = {};
  drivers.forEach((d) => { counts[pitStops(d)] = (counts[pitStops(d)] ?? 0) + 1; });
  const [common, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] ?? ["–", 0];
  $("stat-pits").textContent = String(total);
  $("stat-pits-note").textContent = `Most common: ${common}-stop (${n} drivers)`;

  const winner = drivers.find((d) => d.finish_position === 1);
  const chips = $("stat-strategy");
  chips.replaceChildren();
  const wStints = stints.filter((s) => s.driver_number === winner?.driver_number);
  wStints.forEach((s, i) => {
    if (i) chips.appendChild(el("span", { text: "›", className: "arrow-sep" }));
    chips.appendChild(tyreToken(s.compound));
  });
  if (!wStints.length) chips.textContent = "–";
  setNote("stat-strategy-note", winner, winner ? `${winner.name_acronym} · ${pitStops(winner)}-stop · ${laps} laps` : "");
}

function setNote(id, driver, text) {
  const note = $(id);
  note.replaceChildren();
  if (driver) note.appendChild(el("span", { className: "t-bar", style: { "--team": teamColour(driver), height: "12px", width: "3px" } }));
  note.appendChild(el("span", { text }));
}

function renderTower() {
  const list = $("tower-list");
  list.replaceChildren();
  state.race.drivers.forEach((d, i) => {
    const delta = fmtDelta(d.positions_gained);
    const isFastest = d.driver_number === state.race.fastestNo;
    const row = el("button", {
      className: "tower-row",
      style: { "--team": teamColour(d), "--i": String(i) },
      attrs: { type: "button", "aria-pressed": "false", "data-driver": String(d.driver_number), "aria-label": `${d.full_name}, P${d.finish_position}` },
    }, [
      el("span", { text: d.finish_position ?? "–", className: "t-pos" }),
      el("span", { className: "t-bar" }),
      el("span", { className: "t-driver" }, [
        el("span", { text: d.name_acronym, className: "t-acr" }),
        el("span", { text: surname(d.full_name), className: "t-name" }),
      ]),
      el("span", { text: delta.text, className: `t-delta ${delta.cls}` }),
      el("span", { text: pitStops(d), className: "t-num t-muted" }),
      el("span", { text: fmtLap(d.best_lap), className: `t-num${isFastest ? " purple" : ""}` }),
      el("span", { text: fmtLap(d.avg_pace), className: "t-num t-muted t-avg" }),
    ]);
    row.addEventListener("click", () => toggleFocus(d.driver_number));
    list.appendChild(el("li", {}, [row]));
  });
}

// ---------------------------------------------------------------- focus
function toggleFocus(n) { setFocus(state.focus === n ? null : n); }

function setFocus(n) {
  if (state.focus === n) return;
  state.focus = n;
  const key = state.sessions[state.index].session_key;
  history.replaceState(null, "", `#${key}${n != null ? `-${n}` : ""}`);
  renderFocusDependent(false);
}

function renderFocusDependent(animate) {
  const f = state.focus;
  $("tower").classList.toggle("has-focus", f != null);
  document.querySelectorAll(".tower-row").forEach((r) => r.setAttribute("aria-pressed", String(Number(r.dataset.driver) === f)));
  renderFocusCard();
  renderSlope(animate);
  renderStrategy(animate);
  renderDeg(animate);
}

function renderFocusCard() {
  const card = $("focus-card");
  const d = state.race.byNumber[state.focus];
  if (!d) { card.hidden = true; card.replaceChildren(); return; }
  card.hidden = false;
  card.style.setProperty("--team", teamColour(d));
  const myStints = state.race.stints.filter((s) => s.driver_number === d.driver_number);
  const delta = fmtDelta(d.positions_gained);
  const metric = (label, ...nodes) => el("div", {}, [el("dt", { text: label }), el("dd", {}, nodes)]);
  const close = el("button", { text: "×", className: "focus-close", attrs: { type: "button", "aria-label": "Clear driver focus" } });
  close.addEventListener("click", () => setFocus(null));
  card.replaceChildren(
    el("div", { text: d.name_acronym, className: "focus-acr" }),
    el("div", {}, [
      el("p", { text: d.full_name, className: "focus-name" }),
      el("p", { text: `${d.team_name ?? ""} · #${d.driver_number}`, className: "focus-team" }),
      el("dl", { className: "focus-metrics" }, [
        metric("Grid → Flag", el("span", { text: `P${d.start_position} → P${d.finish_position}` }), el("span", { text: delta.text, className: delta.cls })),
        metric("Best lap", el("span", { text: fmtLap(d.best_lap), className: d.driver_number === state.race.fastestNo ? "t-num purple" : "" })),
        metric("Avg pace", el("span", { text: fmtLap(d.avg_pace) })),
        metric("Pit stops", el("span", { text: String(pitStops(d)) })),
        metric("Tyres", ...myStints.map((s) => tyreToken(s.compound, true))),
      ]),
    ]),
    close,
  );
}

// ---------------------------------------------------------------- charts
const baseText = { fontFamily: T.body, color: T.ink2 };
const tooltipBase = {
  backgroundColor: T.panel2, borderColor: T.line2, borderWidth: 1, padding: [10, 12],
  textStyle: { color: T.ink, fontFamily: T.body, fontSize: 13 },
  extraCssText: "box-shadow:0 10px 30px rgba(0,0,0,.45);border-radius:6px;",
};
function tipHead(d, sub) {
  return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">` +
    `<span style="width:4px;height:18px;border-radius:2px;background:${esc(teamColour(d))}"></span>` +
    `<strong style="font-family:${esc(T.display)};font-size:17px;letter-spacing:.03em">${esc(d.name_acronym)}</strong>` +
    `<span style="color:${T.ink2}">${esc(sub)}</span></div>`;
}
function tipRow(label, value) {
  return `<div style="display:flex;justify-content:space-between;gap:18px;line-height:1.7">` +
    `<span style="color:${T.ink2}">${esc(label)}</span><strong style="font-family:${esc(T.mono)};font-size:12px">${esc(value)}</strong></div>`;
}
const dimmed = (n) => state.focus != null && state.focus !== n;

// Grid -> Flag slope chart
function renderSlope(animate) {
  const { drivers } = state.race;
  const field = drivers.filter((d) => d.start_position != null && d.finish_position != null);
  const maxPos = Math.max(20, ...field.map((d) => Math.max(d.start_position, d.finish_position)));

  const series = field.map((d) => {
    const g = d.positions_gained ?? 0;
    const colour = g > 0 ? T.gain : g < 0 ? T.loss : T.flat;
    const isFocus = state.focus === d.driver_number;
    const op = dimmed(d.driver_number) ? 0.1 : 1;
    const lab = (pos, side) => ({
      show: true, position: side, distance: 10, opacity: dimmed(d.driver_number) ? 0.3 : 1,
      formatter: side === "left" ? `{a|${d.name_acronym}}  {p|P${pos}}` : `{p|P${pos}}  {a|${d.name_acronym}}`,
      rich: {
        a: { fontFamily: T.display, fontWeight: 800, fontSize: 14, color: isFocus ? T.ink : "#d5d8dd" },
        p: { fontFamily: T.mono, fontSize: 11, color: T.ink3 },
      },
    });
    return {
      id: String(d.driver_number),
      type: "line",
      z: isFocus ? 10 : 2,
      data: [
        { value: d.start_position, driverNumber: d.driver_number, label: lab(d.start_position, "left") },
        { value: d.finish_position, driverNumber: d.driver_number, label: lab(d.finish_position, "right") },
      ],
      symbol: "circle", symbolSize: isFocus ? 12 : 8,
      lineStyle: { color: colour, width: isFocus ? 4 : 2, opacity: op },
      itemStyle: { color: colour, borderColor: T.panel, borderWidth: 2, opacity: op },
      emphasis: { focus: "series", lineStyle: { width: 4 } },
      blur: { lineStyle: { opacity: 0.08 }, itemStyle: { opacity: 0.08 }, label: { opacity: 0.2 } },
      driver: d,
    };
  });

  state.charts.slope.setOption({
    animation: animate, animationDuration: 500,
    textStyle: baseText,
    grid: { left: 92, right: 92, top: 36, bottom: 12 },
    xAxis: {
      type: "category", data: ["GRID", "FLAG"], boundaryGap: false, position: "top",
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: T.ink2, fontFamily: T.display, fontWeight: 800, fontSize: 14, margin: 14 },
      splitLine: { show: true, lineStyle: { color: T.line2 } },
    },
    yAxis: { type: "value", inverse: true, min: 0.5, max: maxPos + 0.5, show: false },
    tooltip: {
      ...tooltipBase, trigger: "item",
      formatter: (p) => {
        const d = state.race.byNumber[p.data.driverNumber];
        return `<div style="min-width:200px">${tipHead(d, d.team_name ?? "")}` +
          tipRow("Grid → Flag", `P${d.start_position} → P${d.finish_position}`) +
          tipRow("Positions", fmtDelta(d.positions_gained).text) +
          tipRow("Pit stops", pitStops(d)) + `</div>`;
      },
    },
    series,
  }, true);
}

// Tyre strategy timeline
function renderStrategy(animate) {
  const { drivers, stints, byNumber } = state.race;
  const order = drivers.map((d) => d.driver_number);
  const maxLap = Math.max(1, ...stints.map((s) => s.lap_end ?? 0), ...drivers.map((d) => d.laps_completed ?? 0));
  const data = stints
    .filter((s) => byNumber[s.driver_number] && s.lap_start != null && s.lap_end != null)
    .map((s) => ({ value: [s.lap_start - 1, s.lap_end, order.indexOf(s.driver_number)], stint: s, driverNumber: s.driver_number }));

  const box = $("chart-strategy");
  const height = `${Math.max(320, order.length * 26 + 70)}px`;
  if (box.style.height !== height) { box.style.height = height; state.charts.strategy.resize(); }

  state.charts.strategy.setOption({
    animation: animate, animationDuration: 500,
    textStyle: baseText,
    grid: { left: 52, right: 14, top: 38, bottom: 10 },
    xAxis: {
      type: "value", min: 0, max: maxLap, position: "top", interval: maxLap > 40 ? 10 : 5,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: T.ink2, fontFamily: T.mono, fontSize: 11 },
      splitLine: { lineStyle: { color: T.line } },
      axisPointer: {
        show: true, type: "line", snap: false, triggerTooltip: false,
        lineStyle: { color: T.ink2, type: "dashed", width: 1 },
        label: {
          show: true, backgroundColor: T.red, color: "#fff", fontFamily: T.display, fontWeight: 800, padding: [3, 6],
          formatter: (p) => `LAP ${Math.min(maxLap, Math.max(1, Math.ceil(p.value)))}`,
        },
      },
    },
    yAxis: {
      type: "category", inverse: true, data: order.map((n) => byNumber[n].name_acronym),
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: {
        fontFamily: T.display, fontWeight: 800, fontSize: 14,
        color: (value, idx) => (state.focus == null || order[idx] === state.focus ? T.ink : T.ink3),
      },
      splitArea: { show: true, areaStyle: { color: ["rgba(255,255,255,0.025)", "rgba(0,0,0,0)"] } },
    },
    tooltip: {
      ...tooltipBase, trigger: "item",
      formatter: (p) => {
        const s = p.data.stint, d = byNumber[s.driver_number];
        return `<div style="min-width:210px">${tipHead(d, `Stint ${s.stint_number}`)}` +
          tipRow("Compound", compoundOf(s.compound).label) +
          tipRow("Laps", `${s.lap_start}–${s.lap_end} (${s.stint_laps})`) +
          tipRow("Tyre age at fit", `${s.tyre_age_at_start ?? "–"} laps`) +
          tipRow("Avg pace", fmtLap(s.avg_stint_pace)) +
          tipRow("Degradation", fmtDeg(s.deg_per_lap)) + `</div>`;
      },
    },
    series: [{
      type: "custom", data, encode: { x: [0, 1], y: 2 },
      renderItem: (params, api) => {
        const row = api.value(2);
        const a = api.coord([api.value(0), row]);
        const b = api.coord([api.value(1), row]);
        const h = Math.min(api.size([0, 1])[1] * 0.62, 16);
        const rect = echarts.graphic.clipRectByRect(
          { x: a[0] + 1.5, y: a[1] - h / 2, width: Math.max(b[0] - a[0] - 3, 1), height: h },
          { x: params.coordSys.x, y: params.coordSys.y, width: params.coordSys.width, height: params.coordSys.height },
        );
        if (!rect) return null;
        const item = data[params.dataIndex];
        const c = compoundOf(item.stint.compound);
        const opacity = dimmed(item.driverNumber) ? 0.18 : 1;
        const children = [{ type: "rect", shape: { ...rect, r: 3 }, style: { fill: c.color, opacity } }];
        if (rect.width >= 16) {
          children.push({
            type: "text", silent: true,
            style: {
              text: c.letter, x: rect.x + 8, y: rect.y + rect.height / 2, fill: c.text, opacity,
              font: `800 11px ${T.display}`, align: "center", verticalAlign: "middle",
            },
          });
        }
        return { type: "group", children };
      },
    }],
  }, true);
}

// Pace vs degradation map
function renderDeg(animate) {
  const { stints, byNumber } = state.race;
  const usable = stints.filter((s) => s.deg_per_lap != null && s.avg_stint_pace != null && byNumber[s.driver_number]);
  const present = Object.keys(COMPOUNDS).filter((k) => usable.some((s) => compoundKey(s.compound) === k));
  const medPace = median(usable.map((s) => s.avg_stint_pace));
  const medDeg = median(usable.map((s) => s.deg_per_lap));

  const series = present.map((k) => {
    const c = COMPOUNDS[k];
    return {
      name: c.label, type: "scatter", symbol: c.symbol,
      data: usable.filter((s) => compoundKey(s.compound) === k).map((s) => {
        const focus = state.focus === s.driver_number;
        return {
          value: [s.avg_stint_pace, s.deg_per_lap], stint: s, driverNumber: s.driver_number,
          symbolSize: focus ? 18 : 11,
          itemStyle: { opacity: dimmed(s.driver_number) ? 0.12 : 1, borderColor: focus ? T.ink : T.panel, borderWidth: 2 },
          label: focus ? { show: true, formatter: byNumber[s.driver_number].name_acronym, position: "top", color: T.ink, fontFamily: T.display, fontWeight: 800 } : undefined,
          z: focus ? 10 : 2,
        };
      }),
      itemStyle: { color: c.color },
      emphasis: { scale: 1.5 },
    };
  });

  if (medPace != null && medDeg != null) {
    series.push({
      type: "scatter", data: [], silent: true,
      markLine: {
        silent: true, symbol: "none",
        lineStyle: { color: T.ink3, type: [6, 4], width: 1.5 },
        label: { color: T.ink2, fontFamily: T.mono, fontSize: 11 },
        data: [
          { xAxis: medPace, label: { formatter: `median pace ${fmtLap(medPace)}`, position: "end" } },
          { yAxis: medDeg, label: { formatter: `median ${fmtDeg(medDeg).replace(" s/lap", "")}`, position: "end" } },
        ],
      },
    });
  }

  state.charts.deg.setOption({
    animation: animate, animationDuration: 500,
    textStyle: baseText,
    grid: { left: 58, right: 110, top: 44, bottom: 44 },
    legend: {
      data: present.map((k) => COMPOUNDS[k].label), top: 0, right: 0, itemWidth: 12, itemHeight: 12, itemGap: 16,
      textStyle: { color: T.ink2, fontFamily: T.body },
    },
    graphic: usable.length ? [] : [{ type: "text", left: "center", top: "middle", style: { text: "No stints with enough representative laps", fill: T.ink2, font: `500 14px ${T.body}` } }],
    xAxis: {
      type: "value", scale: true, name: "◀ FASTER    AVERAGE STINT PACE    SLOWER ▶", nameLocation: "middle", nameGap: 28,
      nameTextStyle: { color: T.ink3, fontFamily: T.display, fontWeight: 700 },
      axisLabel: { color: T.ink2, fontFamily: T.mono, fontSize: 11, formatter: (v) => fmtLap(v).replace(/\.\d+$/, "") },
      axisLine: { lineStyle: { color: T.line2 } },
      splitLine: { lineStyle: { color: T.line } },
    },
    yAxis: {
      type: "value", name: "TYRE WEAR  s/lap  ▲ MORE", nameGap: 14,
      nameTextStyle: { color: T.ink3, fontFamily: T.display, fontWeight: 700, align: "left", padding: [0, 0, 0, -50] },
      axisLabel: { color: T.ink2, fontFamily: T.mono, fontSize: 11 },
      axisLine: { show: true, lineStyle: { color: T.line2 } },
      splitLine: { lineStyle: { color: T.line } },
    },
    tooltip: {
      ...tooltipBase, trigger: "item",
      formatter: (p) => {
        if (!p.data?.stint) return "";
        const s = p.data.stint, d = byNumber[s.driver_number];
        return `<div style="min-width:210px">${tipHead(d, `Stint ${s.stint_number} · ${compoundOf(s.compound).label}`)}` +
          tipRow("Degradation", fmtDeg(s.deg_per_lap)) +
          tipRow("Avg pace", fmtLap(s.avg_stint_pace)) +
          tipRow("Laps", `${s.lap_start}–${s.lap_end}`) +
          tipRow("Representative laps", `${s.clean_laps} of ${s.stint_laps}`) + `</div>`;
      },
    },
    series,
  }, true);
}

// ---------------------------------------------------------------- compound report + table
function renderCompoundReport() {
  const { stints, byNumber } = state.race;
  const box = $("compound-report");
  box.replaceChildren();
  const used = Object.keys(COMPOUNDS).filter((k) => stints.some((s) => compoundKey(s.compound) === k));
  if (!used.length) { box.appendChild(el("p", { text: "No stint data for this race.", className: "c-empty" })); return; }
  used.forEach((k) => {
    const c = COMPOUNDS[k];
    const rows = stints.filter((s) => compoundKey(s.compound) === k);
    const longest = rows.reduce((a, b) => ((b.stint_laps ?? 0) > (a.stint_laps ?? 0) ? b : a), rows[0]);
    const item = (label, value) => [el("dt", { text: label }), el("dd", { text: value })];
    box.appendChild(el("article", { className: "c-card" }, [
      tyreToken(k),
      el("h3", { text: c.label }),
      el("dl", {}, [
        ...item("Stints", String(rows.length)),
        ...item("Longest", longest ? `${longest.stint_laps} · ${byNumber[longest.driver_number]?.name_acronym ?? ""}` : "–"),
        ...item("Med. pace", fmtLap(median(rows.map((s) => s.avg_stint_pace)))),
        ...item("Med. deg", fmtDeg(median(rows.map((s) => s.deg_per_lap))).replace(" s/lap", "")),
      ]),
    ]));
  });
}

function renderStintTable() {
  const { drivers, stints, byNumber } = state.race;
  const order = drivers.map((d) => d.driver_number);
  const body = $("stints-table").querySelector("tbody");
  body.replaceChildren();
  [...stints]
    .filter((s) => byNumber[s.driver_number])
    .sort((a, b) => order.indexOf(a.driver_number) - order.indexOf(b.driver_number) || a.stint_number - b.stint_number)
    .forEach((s) => {
      const d = byNumber[s.driver_number];
      body.appendChild(el("tr", {}, [
        el("td", {}, [el("span", { className: "cell-flex" }, [
          el("span", { className: "t-bar", style: { "--team": teamColour(d), height: "14px" } }),
          el("strong", { text: d.name_acronym }),
        ])]),
        el("td", { text: s.stint_number, className: "r" }),
        el("td", {}, [el("span", { className: "cell-flex" }, [tyreToken(s.compound, true), el("span", { text: compoundOf(s.compound).label })])]),
        el("td", { text: `${s.lap_start}–${s.lap_end}`, className: "r" }),
        el("td", { text: s.tyre_age_at_start ?? "–", className: "r" }),
        el("td", { text: s.clean_laps ?? "–", className: "r" }),
        el("td", { text: fmtLap(s.avg_stint_pace), className: "r" }),
        el("td", { text: fmtDeg(s.deg_per_lap), className: "r" }),
      ]));
    });
}

function buildCompoundKey() {
  const list = $("compound-key");
  ["SOFT", "MEDIUM", "HARD", "INTERMEDIATE", "WET"].forEach((k) => {
    list.appendChild(el("li", {}, [tyreToken(k, true), el("span", { text: COMPOUNDS[k].label })]));
  });
}

document.addEventListener("DOMContentLoaded", init);
