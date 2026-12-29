// Local server: runs the TV dashboard on its Windows host, and local development.
// It refreshes its own copy of the data in .live/ every 10 minutes (the sources'
// own cadence), because the GitHub Actions schedule behind the public GitHub
// Pages site can lag by hours. Open http://localhost:4173/.
import { constants } from "node:fs";
import http from "node:http";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DOCS_DATA_DIR, refresh } from "./scripts/prefetch.mjs";
import { getWeather, getRiverStation, getRadar } from "./scripts/sources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "docs");
const liveDir = path.join(__dirname, ".live");
const port = Number(process.env.PORT || 4173);
const REFRESH_MS = 10 * 60_000;

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function json(res, status, body) {
  setCors(res);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, safePath);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  // /data/* comes from the live folder first, then from the committed copy.
  const livePath = path.dirname(filePath) === DOCS_DATA_DIR ? path.join(liveDir, path.basename(filePath)) : null;
  try {
    const data = livePath
      ? await readFile(livePath).catch(() => readFile(filePath))
      : await readFile(filePath);
    const ext = path.extname(filePath);
    const type =
      ext === ".html" ? "text/html; charset=utf-8" :
      ext === ".css" ? "text/css; charset=utf-8" :
      ext === ".js" ? "text/javascript; charset=utf-8" :
      ext === ".json" ? "application/json; charset=utf-8" :
      ext === ".png" ? "image/png" :
      "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    setCors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    // Legacy live API routes, kept for local debugging only.
    if (url.pathname === "/api/weather") return json(res, 200, await getWeather());
    if (url.pathname === "/api/water") return json(res, 200, await getRiverStation());
    if (url.pathname === "/api/radar") return json(res, 200, await getRadar());
    if (url.pathname === "/api/summary") {
      const [weather, water, radar] = await Promise.all([getWeather(), getRiverStation(), getRadar()]);
      return json(res, 200, { weather, water, radar, updatedAt: new Date().toISOString() });
    }
    return serveStatic(req, res);
  } catch (error) {
    return json(res, 500, {
      error: error.message,
      updatedAt: new Date().toISOString(),
    });
  }
});

// Start from the committed data (without overwriting what is already there), then
// keep refreshing. A failed round leaves the previous files in place.
async function keepLive() {
  await mkdir(liveDir, { recursive: true });
  for (const file of ["summary.json", "water-history.json"])
    await copyFile(path.join(DOCS_DATA_DIR, file), path.join(liveDir, file), constants.COPYFILE_EXCL).catch(() => {});
  for (;;) {
    await refresh(liveDir).catch((error) => console.error(`[refresh] ${error.message}`));
    await new Promise((resolve) => setTimeout(resolve, REFRESH_MS));
  }
}

server.listen(port, () => {
  keepLive();
  console.log(`Watcher dashboard running at http://localhost:${port}`);
});
