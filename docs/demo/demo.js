import { CATEGORIES, buildData, normalizeSelection } from "./scenarios.js";
import { activeQuakes, evaluateAlert } from "../alert.js";

// Same origin as the real dashboard: earthquakes closed here must not reach its list.
Object.defineProperty(window, "localStorage", { value: window.sessionStorage });

// Intercept the three data requests before app.js starts loading.
const originalFetch = window.fetch.bind(window);
let simulated = null;
const DATA_KEYS = {
  "summary.json": "summary",
  "quakes.json": "quakes",
  "power.json": "power",
};

function refresh(now = Date.now()) {
  simulated = buildData(selection, now, quakeAt);
  return simulated;
}

window.fetch = (input, init) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
  let pathname = "";
  try {
    pathname = new URL(raw, location.href).pathname;
  } catch {
    return originalFetch(input, init);
  }
  const match = pathname.match(/\/data\/([^/]+)$/);
  if (!match) return originalFetch(input, init);
  const key = DATA_KEYS[match[1]];
  if (!key) return Promise.resolve(new Response("Not found", { status: 404 }));
  const data = refresh();
  return Promise.resolve(new Response(JSON.stringify(data[key]), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  }));
};

let selection = normalizeSelection(new URLSearchParams(location.search));
let quakeAt = Date.now();
refresh(quakeAt);

function writeQuery() {
  const params = new URLSearchParams();
  for (const { key, options } of CATEGORIES) {
    if (selection[key] !== options[0].value) params.set(key, selection[key]);
  }
  const query = params.toString();
  history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}`);
}
writeQuery();

const toggle = document.createElement("button");
toggle.id = "demoToggle";
toggle.type = "button";
toggle.textContent = "測試";
toggle.setAttribute("aria-controls", "demoPanel");
toggle.setAttribute("aria-expanded", "true");
document.querySelector(".brand h1").after(toggle);

const panel = document.createElement("section");
panel.id = "demoPanel";
panel.setAttribute("aria-label", "測試資料");
for (const { key, label, options } of CATEGORIES) {
  const row = document.createElement("div");
  row.className = "demo-row";
  const name = document.createElement("span");
  name.className = "demo-label";
  name.textContent = label;
  row.append(name);
  for (const option of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.category = key;
    button.dataset.value = option.value;
    button.textContent = option.label;
    button.setAttribute("aria-pressed", String(selection[key] === option.value));
    button.addEventListener("click", () => choose(key, option.value));
    row.append(button);
  }
  panel.append(row);
}

const reset = document.createElement("button");
reset.type = "button";
reset.id = "demoReset";
reset.textContent = "全部恢復正常";
reset.addEventListener("click", resetAll);

const notice = document.createElement("button");
notice.type = "button";
notice.id = "demoNotice";
notice.textContent = "顯示定時回報";
notice.addEventListener("click", async () => {
  const app = await import("../app.js");
  app.showNoticeNow();
});

const result = document.createElement("p");
result.id = "demoResult";
const actions = document.createElement("div");
actions.className = "demo-actions";
const back = document.createElement("a");
back.id = "demoBack";
back.href = document.baseURI; // the real dashboard, see build-demo.mjs
back.textContent = "回正式看板";
actions.append(reset, notice, back, result);
panel.append(actions);
document.querySelector(".stage").append(panel);

function setPanelOpen(open) {
  panel.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
}

toggle.addEventListener("click", () => setPanelOpen(panel.hidden));

// "click", not "pointerdown": scrolling the phone layout must not close the menu.
document.addEventListener("click", (event) => {
  if (panel.hidden || panel.contains(event.target) || toggle.contains(event.target)) return;
  setPanelOpen(false);
});

const strip = document.createElement("div");
strip.id = "demoStrip";
strip.textContent = "測試頁面・非實際警報・閒置 10 分鐘自動返回";
document.body.prepend(strip);

function syncButtons() {
  for (const button of panel.querySelectorAll("button[data-category]")) {
    button.setAttribute("aria-pressed", String(selection[button.dataset.category] === button.dataset.value));
  }
}

function closedQuakeIds() {
  try {
    const stored = JSON.parse(localStorage.getItem("closedQuakes"));
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function updateResult(now = Date.now()) {
  const data = refresh(now);
  const quakes = activeQuakes(data.quakes, closedQuakeIds(), now);
  const alert = evaluateAlert(data.summary, now, quakes);
  result.textContent = `判定：底色 ${alert.level}｜降雨 ${alert.rainLevel}｜水位 ${alert.water.state}｜電力 ${alert.power.state}｜地震 ${quakes.length} 起`;
}

async function apply() {
  const now = Date.now();
  refresh(now);
  writeQuery();
  syncButtons();
  updateResult(now);
  const app = await import("../app.js");
  app.forgetAlarms();
  await app.load();
}

function choose(category, value) {
  selection = { ...selection, [category]: value };
  // Always restart the quake timer so a closed pop-up opens again.
  if (category === "quake") quakeAt = Date.now();
  apply();
}

function resetAll() {
  selection = normalizeSelection({});
  apply();
}

syncButtons();
updateResult();
setInterval(() => updateResult(), 15_000);
new MutationObserver(() => updateResult()).observe(document.getElementById("quake"), {
  attributes: true,
  attributeFilter: ["hidden"],
});

// The TV must not stay on simulated alerts if someone walks away.
const IDLE_MS = 10 * 60_000;
let lastUsed = Date.now();
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { lastUsed = Date.now(); }, true);
setInterval(() => {
  if (Date.now() - lastUsed >= IDLE_MS) location.replace(document.baseURI);
}, 5_000);
