import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { draw } from "../docs/make-screenshot.js";
import { CHECKS } from "../src/checks.js";
import { run } from "./helpers.js";

const url = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(url(path), "utf8");
const readme = read("README.md");

test("the check tables match the code", () => {
  const rows = [...readme.matchAll(/^\| `([a-z-]+)` \| (error|warning) \| (.+) \|$/gm)].map((row) => [row[1], [row[2], row[3]]]);
  assert.deepEqual(Object.fromEntries(rows), CHECKS);
});

test("every reported check is listed", () => {
  const code = ["apple", "android", "doctor"].map((name) => read(`src/${name}.js`)).join("\n");
  const used = new Set([...code.matchAll(/(?:report\(|check: )"([a-z-]+)"/g)].map((match) => match[1]));
  assert.ok(used.size > 15);
  for (const check of used) assert.ok(Object.hasOwn(CHECKS, check), check);
});

test("options and action inputs match", async () => {
  const help = (await run(["--help"])).output;
  const options = [...help.matchAll(/^ {2}--([a-z-]+)/gm)].map((match) => match[1]);
  const documented = [...readme.matchAll(/^\| `--([a-z-]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(documented, options.filter((name) => !["help", "version"].includes(name)));
  const inputs = [...read("action.yml").split("runs:")[0].matchAll(/^ {2}([a-z-]+):$/gm)].map((match) => match[1]);
  const table = readme.split("| Input |")[1].split("\n\n")[0];
  assert.deepEqual([...table.matchAll(/^\| `([a-z-]+)` \|/gm)].map((match) => match[1]), inputs);
});

test("links inside the page work", () => {
  const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map((match) => match[1].toLowerCase().replace(/[^\w\- ]/g, "").replace(/ /g, "-"));
  for (const [, anchor] of readme.matchAll(/\]\(#([\w-]+)\)/g)) assert.ok(headings.includes(anchor), anchor);
  for (const [, path] of readme.matchAll(/\]\((?!#|https?:)([^)]+)\)/g)) assert.ok(existsSync(url(path)), path);
});

test("the demo command finds every planted problem", async () => {
  const demo = (path) => fileURLToPath(url(`examples/demo${path}`));
  const { code, output, requests } = await run(["https://shop.example.com/products/sale-1", "--project", demo(""), "--local", demo("/website")]);
  assert.equal(code, 1);
  assert.equal(requests.length, 0);
  for (const check of ["ios-domain", "ios-cold-launch", "android-filter", "android-fingerprint", "link-ios"]) assert.match(output, new RegExp(`[✗!] .*  ${check}`));
});

test("the screenshot is current", async () => assert.equal(read("docs/demo.svg"), await draw()));
