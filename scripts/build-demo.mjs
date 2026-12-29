// Writes docs/demo/index.html, the test page, from docs/index.html, so both always
// have the same markup. Run `npm run demo:build` after a change to docs/index.html;
// a test fails if that was forgotten.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const docs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs");

// Each place must be found exactly once: a page without the demo files would show
// real data under the test address.
const CHANGES = [
  // Every relative address, the data included, then resolves as on the dashboard.
  ['<meta charset="utf-8">', '<meta charset="utf-8">\n    <base href="../">\n    <meta name="robots" content="noindex, nofollow">'],
  ["<title>農工中心氣象與水位</title>", "<title>【測試】農工中心氣象與水位</title>"],
  ['<link rel="stylesheet" href="./styles.css">', '<link rel="stylesheet" href="./styles.css">\n    <link rel="stylesheet" href="./demo/demo.css">'],
  ['\n          <a class="demo-link" href="./demo/">測試</a><!-- DEMO-ONLY -->', ""],
  ['<script src="./app.js" type="module"></script>', '<script src="./demo/demo.js" type="module"></script>\n    <script src="./app.js" type="module"></script>'],
];

export function buildDemoHtml(html) {
  return CHANGES.reduce((page, [from, to]) => {
    if (page.split(from).length !== 2) throw new Error(`build-demo: expected exactly one ${from.trim()} in docs/index.html`);
    return page.replace(from, () => to);
  }, html);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(path.join(docs, "demo", "index.html"), buildDemoHtml(await readFile(path.join(docs, "index.html"), "utf-8")));
}
