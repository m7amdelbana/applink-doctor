/** Draws docs/demo.svg from the real output for examples/demo. */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { diagnose } from "../src/doctor.js";
import { MARKS, summary } from "../src/report.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const COLORS = { pass: "#7ee787", info: "#8b949e", warning: "#e3b341", error: "#ff7b72" };
const WIDTH = 1060;
const LINE = 21;

export async function draw() {
  const { sections } = await diagnose({
    target: "https://shop.example.com/products/sale-1",
    projectPath: file("examples/demo"),
    local: file("examples/demo/website"),
  });
  let y = 62;
  const rows = [`<text x="24" y="${y}" fill="#7ee787">$ applink-doctor https://shop.example.com/products/sale-1 --project . --local website</text>`];
  for (const { title, results } of sections) {
    y += LINE + 12;
    rows.push(`<text x="24" y="${y}" fill="#f0f6fc" font-weight="bold">${escape(title)}</text>`);
    for (const { status, message, fix, check } of results) {
      y += LINE;
      rows.push(`<text y="${y}"><tspan x="40" fill="${COLORS[status]}">${MARKS[status]}</tspan><tspan x="60" fill="#c9d1d9">${escape(message)}</tspan></text>`);
      if (status !== "pass") rows.push(`<text x="${WIDTH - 24}" y="${y}" text-anchor="end" fill="#8b949e">${check}</text>`);
      if (!fix) continue;
      y += LINE;
      rows.push(`<text x="60" y="${y}" fill="#79c0ff">→ ${escape(fix)}</text>`);
    }
  }
  y += LINE + 12;
  rows.push(`<text x="24" y="${y}" fill="#f0f6fc">${escape(summary(sections))}</text>`);
  const height = y + 24;
  const dots = ["#ff5f57", "#febc2e", "#28c840"].map((color, i) => `<circle cx="${24 + 20 * i}" cy="22" r="6" fill="${color}"/>`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" ` +
    'font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="13">' +
    `<title>applink-doctor output: ${escape(summary(sections))}</title>` +
    `<rect width="${WIDTH}" height="${height}" rx="10" fill="#0d1117"/>${dots.join("")}${rows.join("")}</svg>\n`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(file("docs/demo.svg"), await draw());
