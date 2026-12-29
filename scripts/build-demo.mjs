import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsDir = path.join(root, "docs");
const demoDir = path.join(root, "demo");
const outDir = path.join(root, "out", "demo");

function replaceOnce(html, search, replacement) {
  const at = html.indexOf(search);
  if (at < 0 || at !== html.lastIndexOf(search))
    throw new Error(`build-demo: expected exactly one "${search}" in docs/index.html`);
  return html.slice(0, at) + replacement + html.slice(at + search.length);
}

export function buildDemoHtml(html) {
  let page = replaceOnce(
    html,
    "<title>農工中心氣象與水位</title>",
    "<title>【測試】農工中心氣象與水位</title>",
  );
  page = replaceOnce(
    page,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n    <meta name="robots" content="noindex, nofollow">',
  );
  page = replaceOnce(
    page,
    '<link rel="stylesheet" href="./styles.css">',
    '<link rel="stylesheet" href="./styles.css">\n    <link rel="stylesheet" href="./demo.css">',
  );
  page = replaceOnce(
    page,
    '<script src="./app.js" type="module"></script>',
    '<script src="./demo.js" type="module"></script>\n    <script src="./app.js" type="module"></script>',
  );
  return page;
}

export async function buildDemo() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const docsFiles = ["app.js", "alert.js", "temp-color.js", "styles.css"];
  const demoFiles = ["scenarios.js", "demo.js", "demo.css"];
  for (const file of docsFiles) await cp(path.join(docsDir, file), path.join(outDir, file));
  for (const file of demoFiles) await cp(path.join(demoDir, file), path.join(outDir, file));
  const html = await readFile(path.join(docsDir, "index.html"), "utf-8");
  const page = buildDemoHtml(html);
  await writeFile(path.join(outDir, "index.html"), page);
  console.log(`Built ${path.relative(root, outDir)} (${docsFiles.length + demoFiles.length + 1} files)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildDemo();
}
