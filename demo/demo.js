import { CATEGORIES, buildData, normalizeSelection } from "./scenarios.js";
import { activeQuakes, evaluateAlert } from "./alert.js";

// Intercept the three data requests before app.js starts loading.
const originalFetch = window.fetch.bind(window);
let simulated = null;
const DATA_FILES = {
  "summary.json": () => simulated.summary,
  "quakes.json": () => simulated.quakes,
  "water-history.json": () => simulated.history,
};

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
  const read = DATA_FILES[match[1]];
  if (!read) return Promise.resolve(new Response("Not found", { status: 404 }));
  return Promise.resolve(new Response(JSON.stringify(read()), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  }));
};

let selection = normalizeSelection(new URLSearchParams(location.search));
let quakeAt = Date.now();
simulated = buildData(selection, quakeAt, quakeAt);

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

const result = document.createElement("p");
result.id = "demoResult";
panel.append(reset, result);
document.querySelector(".stage").append(panel);

toggle.addEventListener("click", () => {
  panel.hidden = !panel.hidden;
  toggle.setAttribute("aria-expanded", String(!panel.hidden));
});

const strip = document.createElement("div");
strip.id = "demoStrip";
strip.textContent = "測試頁面・模擬資料，非實際警報";
document.body.prepend(strip);

function syncButtons() {
  for (const button of panel.querySelectorAll("button[data-category]")) {
    button.setAttribute("aria-pressed", String(selection[button.dataset.category] === button.dataset.value));
  }
}

function updateResult(now = Date.now()) {
  const quakes = activeQuakes(simulated.quakes, [], now);
  const alert = evaluateAlert(simulated.summary, now, quakes);
  result.textContent = `判定：底色 ${alert.level}｜降雨 ${alert.rainLevel}｜水位 ${alert.water.state}｜地震 ${quakes.length} 起`;
}

async function apply() {
  const now = Date.now();
  simulated = buildData(selection, now, quakeAt);
  writeQuery();
  syncButtons();
  updateResult(now);
  const app = await import("./app.js");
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
