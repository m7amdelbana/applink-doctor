/** Checks apple-app-site-association files and matches links against them. */

export const APPLE_FILE = "apple-app-site-association";
const MAX_SIZE = 128 * 1024;
const APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export const parseJson = (body) => {
  try {
    return { value: JSON.parse(body.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { error: error.message };
  }
};

/** Reports problems every hosted file can have. Returns false when the content can't be used. */
export function checkDelivery(response, prefix, owner, report) {
  const check = `${prefix}-file`;
  const { status, location, error } = response;
  if (error) report(check, "error", `Can't download the file: ${error}`, `Open ${response.url} and fix the server.`);
  else if (status >= 300 && status < 400) {
    report(check, "error", `The file redirects to ${location ?? "another address"}`, `${owner} doesn't follow redirects. Serve the file directly at ${response.url}`);
  } else if (status === 404) report(check, "error", "The file is missing", `Add it at ${response.url}`);
  else if (status !== 200) {
    report(check, "error", `The server answers ${status}`, `Make ${response.url} public, with no login, bot protection or country block.`);
  } else return true;
  return false;
}

/** Reports problems in the file and returns its apps, or null when it can't be used. */
export function checkAppleFile(response, report) {
  if (!checkDelivery(response, "apple", "Apple", report)) return null;
  const { value, error } = parseJson(response.body);
  if (error) {
    const html = /^\s*</.test(response.body);
    report("apple-json", "error", html ? "The server sends a web page instead of the file" : `The file isn't valid JSON: ${error}`, "Serve plain JSON, with no signature or HTML around it.");
    return null;
  }
  if (response.size > MAX_SIZE) {
    report("apple-size", "error", `The file is ${Math.ceil(response.size / 1024)} KB; the limit is 128 KB`, "Shorten it, for example with wildcards in the paths.");
  }
  if (!response.local && !/\bjson\b/i.test(response.type)) {
    report("apple-content-type", "warning", `The file is served as ${response.type || "an unknown type"}`, "Send the header Content-Type: application/json");
  }
  return readApps(value, report);
}

function readApps(value, report) {
  const problem = (message, fix) => report("apple-apps", "error", message, fix);
  const links = isObject(value) ? value.applinks : undefined;
  if (!isObject(links)) return problem("The file has no 'applinks' section", 'Add "applinks": { "details": [ … ] }'), null;
  const list = isObject(links.details) ? Object.entries(links.details).map(([appID, item]) => ({ appID, ...item })) : links.details;
  if (!Array.isArray(list) || !list.length) return problem("'applinks' lists no apps", "Add one entry in 'details' for each app."), null;
  const details = [];
  for (const item of list.filter(isObject)) {
    const appIDs = [item.appIDs, item.appID].flat().filter((id) => typeof id === "string");
    if (!appIDs.length) problem("An entry in 'details' has no app ID", 'Add "appIDs": ["TEAMID.com.example.app"]');
    for (const id of appIDs) {
      if (!APP_ID.test(id)) problem(`'${id}' isn't a valid app ID`, "Use your 10-character team ID, a dot, then the bundle ID.");
    }
    const usable = (rules) => Array.isArray(rules) && rules.length > 0;
    if (!usable(item.components) && !usable(item.paths)) {
      problem(`${appIDs[0] ?? "An app"} has no links to open`, 'Add "components": [{ "/": "/*" }], or list the paths you need.');
    }
    const wrong = [item.components ?? []].flat().find((rule) => !isObject(rule));
    if (wrong !== undefined) problem(`'components' contains ${JSON.stringify(wrong)}`, 'Each item must be an object, such as { "/": "/buy/*" }');
    details.push({ appIDs, components: item.components, paths: item.paths, defaults: { ...links.defaults, ...item.defaults } });
  }
  const variables = isObject(links.substitutionVariables) ? links.substitutionVariables : {};
  return { details, variables, appIDs: [...new Set(details.flatMap((item) => item.appIDs))] };
}

const CLASSES = {
  alpha: [/[A-Za-z]/],
  upper: [/[A-Z]/],
  lower: [/[a-z]/],
  alnum: [/[A-Za-z0-9]/],
  digit: [/[0-9]/],
  xdigit: [/[0-9A-Fa-f]/],
  region: [/[A-Z]/, /[A-Z]/],
  lang: [/[a-z]/, /[a-z]/],
};

/** Returns where a pattern can end in the text, for each place it can start. Time grows with length only. */
function advance(tokens, text, starts) {
  let positions = starts;
  for (const token of tokens) {
    const next = new Set();
    if (token === "*") {
      for (let i = Math.min(...positions); i <= text.length; i += 1) next.add(i);
    } else if (token.options) {
      for (const option of token.options) for (const i of advance(option, text, positions)) next.add(i);
    } else {
      for (const i of positions) {
        if (i < text.length && (token === "?" || (token instanceof RegExp ? token.test(text[i]) : token.char === text[i]))) next.add(i + 1);
      }
    }
    if (!next.size) return next;
    positions = next;
  }
  return positions;
}

/** '*' is any text, '?' is one character, and $(name) is a substitution variable. */
function patternMatches(pattern, text, variables, caseSensitive) {
  const wildcards = (part) => [...part].map((char) => (char === "*" || char === "?" ? char : { char }));
  const fold = (value) => (caseSensitive ? value : value.toLowerCase());
  const tokens = pattern.split(/(\$\([^)]*\))/).flatMap((part) => {
    const name = /^\$\(([^)]*)\)$/.exec(part)?.[1];
    if (name !== undefined && Array.isArray(variables[name])) return { options: variables[name].map((value) => wildcards(fold(String(value)))) };
    if (name !== undefined && Object.hasOwn(CLASSES, name)) {
      return caseSensitive ? CLASSES[name] : CLASSES[name].map((item) => new RegExp(item.source, "i"));
    }
    return wildcards(fold(part));
  });
  return advance(tokens, fold(text), new Set([0])).has(text.length);
}

export function decodeText(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function componentMatches(rule, url, variables, defaults) {
  const { caseSensitive = true, percentEncoded = true } = { ...defaults, ...rule };
  const matches = (pattern, text) =>
    typeof pattern === "string" && patternMatches(pattern, percentEncoded ? text : decodeText(text), variables, caseSensitive);
  const query = url.search.slice(1);
  if (rule["/"] !== undefined && !matches(rule["/"], url.pathname)) return false;
  if (rule["#"] !== undefined && !matches(rule["#"], url.hash.slice(1))) return false;
  if (!isObject(rule["?"])) return rule["?"] === undefined || matches(rule["?"], query);
  const items = query.split("&").filter(Boolean).map((item) => [item.split("=")[0], item.split("=").slice(1).join("=")]);
  return Object.entries(rule["?"]).every(([name, pattern]) => {
    const values = items.filter(([key]) => key === name).map(([, value]) => value);
    return (values.length ? values : [""]).every((value) => matches(pattern, value));
  });
}

/** Returns { opens, rule } for a link and an app. The first rule that matches decides. */
export function matchApple(file, appID, link) {
  const url = new URL(link);
  const entry = file.details.find((item) => item.appIDs.includes(appID));
  if (!entry) return { opens: false };
  if (Array.isArray(entry.components)) {
    const rule = entry.components.filter(isObject).find((item) => componentMatches(item, url, file.variables, entry.defaults));
    return { opens: Boolean(rule) && rule.exclude !== true, rule };
  }
  for (const path of Array.isArray(entry.paths) ? entry.paths : []) {
    const [, not, pattern] = /^(NOT\s+)?(.*)$/s.exec(String(path));
    if (patternMatches(pattern, url.pathname, {}, true)) return { opens: !not, rule: path };
  }
  return { opens: false };
}
