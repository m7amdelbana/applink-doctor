import { readFileSync } from "node:fs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const MARKS = { pass: "✓", info: "·", warning: "!", error: "✗" };
const COLORS = { pass: "32", info: "2", warning: "33", error: "31" };
const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
const all = (sections) => sections.flatMap((section) => section.results);

export function summary(sections) {
  const number = (status) => all(sections).filter((result) => result.status === status).length;
  if (!number("error") && !number("warning")) return "Everything looks healthy.";
  return `${count(number("error"), "error")}, ${count(number("warning"), "warning")}, ${number("pass")} passed.`;
}

export function text(sections, color = false) {
  const paint = (code, value) => (color ? `\x1b[${code}m${value}\x1b[0m` : value);
  const lines = [];
  for (const { title, results } of sections) {
    lines.push(paint("1", title));
    for (const { check, status, message, fix, path, line } of results) {
      const place = path && status !== "pass" ? paint("2", `  ${path}:${line}`) : "";
      lines.push(`  ${paint(COLORS[status], MARKS[status])} ${message}${status === "pass" ? "" : paint("2", `  ${check}`)}${place}`);
      if (fix) lines.push(`    → ${fix}`);
    }
    lines.push("");
  }
  return [...lines, summary(sections)].join("\n");
}

export const json = (sections) => JSON.stringify({ sections }, null, 2);

export function github(sections, prefix = "") {
  const escape = (value) => value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const property = (value) => escape(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
  const lines = [];
  for (const { title, results } of sections) {
    for (const { check, status, message, fix, path, line } of results) {
      if (status !== "error" && status !== "warning") continue;
      const place = path ? `file=${property(prefix + path)},line=${line},` : "";
      lines.push(`::${status} ${place}title=${property(check)}::${escape(`${title}: ${message}${fix ? `\n${fix}` : ""}`)}`);
    }
  }
  return [...lines, summary(sections)].join("\n");
}

export function markdown(sections) {
  const cell = (value) => value.replace(/\|/g, "\\|").replace(/</g, "&lt;");
  const lines = ["### applink-doctor", "", summary(sections), ""];
  for (const { title, results } of sections) {
    lines.push(`**${cell(title)}**`, "", "| | Result | Fix |", "| --- | --- | --- |");
    for (const { status, message, fix } of results) lines.push(`| ${MARKS[status]} | ${cell(message)} | ${cell(fix ?? "")} |`);
    lines.push("");
  }
  return lines.join("\n");
}
