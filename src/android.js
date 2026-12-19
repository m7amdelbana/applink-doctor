/** Checks assetlinks.json files and matches links against intent filters. */

import { checkDelivery, decodeText, parseJson } from "./apple.js";

export const ANDROID_FILE = "assetlinks.json";
const RELATION = "delegate_permission/common.handle_all_urls";
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export const normalizeFingerprint = (text) => (text.replace(/[^0-9a-f]/gi, "").toUpperCase().match(/../g) ?? []).join(":");

/** Reports problems in the file and returns its apps, or null when it can't be used. */
export function checkAndroidFile(response, report) {
  if (!checkDelivery(response, "android", "Android", report)) return null;
  const { value, error } = parseJson(response.body);
  if (error) {
    const html = /^\s*</.test(response.body);
    report("android-json", "error", html ? "The server sends a web page instead of the file" : `The file isn't valid JSON: ${error}`, "Serve plain JSON.");
    return null;
  }
  if (!response.local && !/^application\/json\b/i.test(response.type)) {
    report("android-content-type", "error", `The file is served as ${response.type || "an unknown type"}`, "Send the header Content-Type: application/json");
  }
  const problem = (message, fix) => report("android-apps", "error", message, fix);
  if (!Array.isArray(value)) return problem("The file must be a JSON list", "Put the statements inside [ … ]"), null;
  const apps = new Map();
  for (const statement of value) {
    const target = statement?.target;
    if (target?.namespace !== "android_app" || ![statement.relation].flat().includes(RELATION)) continue;
    if (typeof target.package_name !== "string" || !target.package_name) {
      problem("An app has no 'package_name'", "Add your application ID, such as com.example.app");
      continue;
    }
    const fingerprints = [target.sha256_cert_fingerprints ?? []].flat().map(String);
    if (!fingerprints.length) {
      report("android-fingerprint", "error", `${target.package_name} has no certificate fingerprint`, "Copy the SHA-256 fingerprint from Play Console, under App signing.");
    }
    for (const text of fingerprints.filter((item) => !FINGERPRINT.test(item))) {
      const length = normalizeFingerprint(text).length;
      const why = length === 59 ? "is a SHA-1 fingerprint" : length === 95 ? "has the wrong format" : "isn't a SHA-256 fingerprint";
      report("android-fingerprint", "error", `'${text.slice(0, 23)}…' ${why}`, "Use 32 uppercase pairs separated by colons, such as 14:6D:E9:…");
    }
    apps.set(target.package_name, [...(apps.get(target.package_name) ?? []), ...fingerprints]);
  }
  if (!apps.size) {
    problem("No app is allowed to open links", `Add a statement with the relation ${RELATION}`);
    return null;
  }
  return apps;
}

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Android's simple patterns: '.' is any character, and '*' repeats the one before it. */
function patternToRegExp(pattern) {
  const source = pattern.replace(/\\(.)|\.\*|(.)\*|[^]/g, (all, escaped, repeated) => {
    if (escaped) return literal(escaped);
    if (all === ".*") return ".*";
    if (repeated) return `${literal(repeated)}*`;
    return all === "." ? "." : literal(all);
  });
  return new RegExp(`^${source}$`, "s");
}

const PATHS = {
  path: (value, path) => path === value,
  pathPrefix: (value, path) => path.startsWith(value),
  pathSuffix: (value, path) => path.endsWith(value),
  pathPattern: (value, path) => patternToRegExp(value).test(path),
  pathAdvancedPattern: (value, path) => {
    try {
      return new RegExp(`^${value}$`).test(path);
    } catch {
      return false;
    }
  },
};

export const hostMatches = (pattern, host) =>
  pattern === "*" || (pattern.startsWith("*") ? host.endsWith(pattern.slice(1).toLowerCase()) : host === pattern.toLowerCase());

/** Android combines every scheme, host and path in one filter. */
export function filterMatches(filter, link) {
  const url = new URL(link);
  const path = decodeText(url.pathname);
  if (!filter.schemes.includes(url.protocol.slice(0, -1))) return false;
  if (!filter.hosts.some((host) => hostMatches(host, url.hostname))) return false;
  return !filter.paths.length || filter.paths.some(({ kind, value }) => PATHS[kind](value, path));
}
