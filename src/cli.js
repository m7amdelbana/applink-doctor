import { appendFileSync, statSync } from "node:fs";
import { relative, sep } from "node:path";
import { domainToASCII } from "node:url";
import { parseArgs } from "node:util";
import { CHECKS } from "./checks.js";
import { diagnose, isDomain } from "./doctor.js";
import * as report from "./report.js";

const HELP = `Usage: applink-doctor [options] [domain or link]

Find out why your links don't open your app.

  applink-doctor example.com              check a website
  applink-doctor https://example.com/a/1  also check if this link opens the app
  applink-doctor --project path/to/app    check an app and every domain it uses

Options:
  --project <folder>      iOS or Android project to compare with the website
  --platform <name>       check only ios or android
  --fingerprint <sha256>  signing certificate that must be in assetlinks.json
  --local <folder>        read the files from a folder, before you deploy them
  --ignore <checks>       skip these checks, separated by commas
  --format <name>         text (default), json or github
  --fail-on <severity>    error (default), warning or never
  --no-cdn                don't compare with Apple's cached copy
  --list-checks           show every check and exit
  --version               show the version and exit
  --help                  show this help and exit`;

const string = { type: "string" };
const boolean = { type: "boolean" };
const OPTIONS = {
  project: string,
  platform: string,
  fingerprint: string,
  local: string,
  ignore: string,
  format: { ...string, default: "text" },
  "fail-on": { ...string, default: "error" },
  "no-cdn": boolean,
  "list-checks": boolean,
  version: boolean,
  help: { ...boolean, short: "h" },
};

class UsageError extends Error {}

function oneOf(name, value, choices) {
  if (value !== undefined && !choices.includes(value)) throw new UsageError(`--${name} must be ${choices.join(", ")}`);
}

function folder(path) {
  if (path !== undefined && !statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`'${path}' is not a folder`);
  return path;
}

function readTarget(text) {
  if (text === undefined) return undefined;
  if (/^https?:\/\//i.test(text)) {
    if (!URL.canParse?.(text) && URL.canParse) throw new UsageError(`'${text}' isn't a valid link`);
    const url = new URL(text);
    return url.pathname === "/" && !url.search && !url.hash ? url.hostname : url.href;
  }
  if (text.includes("/")) return readTarget(`https://${text}`);
  const domain = domainToASCII(text);
  if (!isDomain(domain)) throw new UsageError(`'${text}' isn't a domain or a link`);
  return domain;
}

async function run(argv, { print, fetch, timeout }) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values: options, positionals } = parsed;
  if (options.help) return print(HELP), 0;
  if (options.version) return print(report.VERSION), 0;
  if (options["list-checks"]) {
    for (const [check, [severity, meaning]] of Object.entries(CHECKS)) print(`${check.padEnd(22)}${severity.padEnd(9)}${meaning}`);
    return 0;
  }
  oneOf("format", options.format, ["text", "json", "github"]);
  oneOf("fail-on", options["fail-on"], ["error", "warning", "never"]);
  oneOf("platform", options.platform, ["ios", "android"]);
  if (options.fingerprint && options.fingerprint.replace(/[^0-9a-f]/gi, "").length !== 64) throw new UsageError("--fingerprint must be a SHA-256 fingerprint");
  const ignored = (options.ignore ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  for (const name of ignored) if (!Object.hasOwn(CHECKS, name)) throw new UsageError(`unknown check '${name}' (run with --list-checks)`);
  if (positionals.length > 1) throw new UsageError("give one domain or link");
  const target = readTarget(positionals[0]);
  const projectPath = folder(options.project);
  if (!target && !projectPath) throw new UsageError("give a domain, a link or --project (see --help)");

  const result = await diagnose({
    target,
    projectPath,
    platform: options.platform,
    fingerprint: options.fingerprint,
    local: folder(options.local),
    cdn: !options["no-cdn"],
    ...(fetch && { fetch }),
    ...(timeout && { timeout }),
  });
  const sections = result.sections
    .map(({ title, results }) => ({ title, results: results.filter((item) => !ignored.includes(item.check)) }))
    .filter(({ results }) => results.length);
  if (!result.sections.length) throw new UsageError(`no app links found in '${projectPath}'`);

  const base = projectPath ? relative(".", projectPath).split(sep).join("/") : "";
  if (options.format === "json") print(report.json(sections));
  else if (options.format === "github") {
    print(report.github(sections, base ? `${base}/` : ""));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.markdown(sections));
  } else print(report.text(sections, process.stdout.isTTY && !process.env.NO_COLOR));
  if (options["fail-on"] === "never") return 0;
  const statuses = sections.flatMap(({ results }) => results.map((item) => item.status));
  return Number(statuses.includes("error") || (options["fail-on"] === "warning" && statuses.includes("warning")));
}

export async function main(argv, { print = console.log, printError = console.error, fetch, timeout } = {}) {
  try {
    return await run(argv, { print, fetch, timeout });
  } catch (error) {
    if (!(error instanceof UsageError) && !error.syscall && !(error instanceof TypeError && error.code === "ERR_INVALID_URL")) throw error;
    printError(`applink-doctor: ${error.message}`);
    return 2;
  }
}
