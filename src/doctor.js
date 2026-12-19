import { ANDROID_FILE, checkAndroidFile, filterMatches, hostMatches, normalizeFingerprint } from "./android.js";
import { APPLE_FILE, checkAppleFile, matchApple, parseJson } from "./apple.js";
import { download, readLocal } from "./net.js";
import { readProject } from "./project.js";

const CDN = "https://app-site-association.cdn-apple.com/a/v1/";
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
const SERVICES = /^(?:applinks|webcredentials|activitycontinuation|appclips):/;
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const unique = (items) => [...new Set(items)];
const names = (items) => (items.length > 4 ? `${items.slice(0, 3).join(", ")} and ${items.length - 3} more apps` : items.join(", "));
const isClosed = (domain) => domain.endsWith(".page.link");

class Section {
  constructor(title) {
    this.title = title;
    this.results = [];
    this.report = (check, status, message, fix, place = {}) => this.results.push({ check, status, message, ...(fix && { fix }), ...place });
  }

  get failed() {
    return this.results.some((result) => result.status === "error");
  }
}

function checkIosProject({ entitlements, code }, section) {
  const { report } = section;
  const correct = new Set();
  for (const { path, domains, used } of entitlements) {
    const before = section.results.length;
    for (const { text, line } of domains) {
      const place = { path, line };
      const [domain, query] = text.replace(SERVICES, "").split("?");
      if (!SERVICES.test(text)) {
        report("ios-domain", "error", `'${text}' has no service in front`, `Write applinks:${text.replace(/^\w+:\/*/, "")}`, place);
      } else if (!/\$\(/.test(domain) && !HOST.test(domain.replace(/^\*\./, ""))) {
        const clean = domain.replace(/^\w+:\/\//, "").split("/")[0];
        report("ios-domain", "error", `'${text}' must be only a domain`, `Write ${text.split(":")[0]}:${clean}`, place);
      } else if (/mode=/.test(query ?? "")) {
        report("ios-developer-mode", "warning", `'${text}' uses developer mode`, "Remove ?mode=… before you release; it only works on development devices.", place);
      }
    }
    if (section.results.length === before) for (const { text } of domains) correct.add(text);
    if (!used) report("ios-entitlements", "warning", "No target uses this entitlements file", "Set it under Signing & Capabilities, or delete it.", { path, line: 1 });
  }
  if (correct.size) report("ios-domain", "pass", `${plural(correct.size, "associated domain")} written correctly`);
  if (code.crossPlatform) return;
  if (!code.app && !code.scene && !code.swiftUI) {
    report("ios-handler", "warning", "No code receives links", "Add .onOpenURL in SwiftUI, or scene(_:continue:) in your scene delegate.");
  } else if (code.sceneDelegate && !code.scene && !code.swiftUI) {
    report("ios-handler", "warning", "Links are handled only in the app delegate, but the app uses scenes", "Move the code to scene(_:continue:); iOS doesn't call the app delegate here.", { path: code.sceneDelegate, line: 1 });
  } else if (code.scene && !code.swiftUI && !code.coldLaunch) {
    report("ios-cold-launch", "warning", "Links are lost when the app isn't running", "Also read connectionOptions.userActivities in scene(_:willConnectTo:options:).", { path: code.sceneDelegate ?? undefined, line: 1 });
  } else report("ios-handler", "pass", "The code receives links");
}

/** Returns what Android needs in a link filter and doesn't find. */
const missingParts = ({ actions, categories }) =>
  [
    !actions.includes("android.intent.action.VIEW") && "action VIEW",
    !categories.includes("android.intent.category.DEFAULT") && "category DEFAULT",
    !categories.includes("android.intent.category.BROWSABLE") && "category BROWSABLE",
  ].filter(Boolean);

function checkAndroidProject({ filters }, section) {
  const { report } = section;
  let complete = 0;
  for (const filter of filters) {
    const { path, line, activity, categories, schemes, hosts, unknownHosts, paths } = filter;
    const browsable = categories.includes("android.intent.category.BROWSABLE");
    if (!browsable && !filter.autoVerify) continue;
    const place = { path, line };
    const before = section.results.length;
    const missing = missingParts(filter);
    if (missing.length) report("android-filter", "error", `${activity}: the link filter is missing ${missing.join(" and ")}`, "Add the missing lines to the intent filter.", place);
    if (!hosts.length && !unknownHosts.length) {
      report("android-filter", "error", `${activity}: the link filter has no host`, 'Add <data android:host="example.com" />', place);
    }
    for (const host of hosts.filter((item) => item !== "*" && !HOST.test(item.replace(/^\*\.?/, "")))) {
      report("android-filter", "error", `${activity}: '${host}' must be only a domain`, "Remove the https:// and the path from android:host.", place);
    }
    for (const { kind, value } of paths) {
      if (/^path(?:Prefix|Pattern)?$/.test(kind) && !/^[/.]/.test(value)) report("android-filter", "error", `${activity}: ${kind} '${value}' never matches`, `Start it with a slash: /${value}`, place);
    }
    const other = schemes.filter((scheme) => !/^https?$/.test(scheme));
    if (filter.autoVerify && other.length) {
      report("android-schemes", "error", `${activity}: '${other[0]}://' shares a filter with web links`, "Move it to its own intent filter; Android may skip verification when they're mixed.", place);
    }
    if (!filter.autoVerify && hosts.length) {
      report("android-auto-verify", "warning", `${activity}: links to ${hosts[0]} open the browser first`, 'Add android:autoVerify="true" to the intent filter.', place);
    }
    if (filter.exported !== "true") report("android-exported", "error", `${activity} can't be opened by a link`, 'Set android:exported="true" on the activity.', place);
    for (const host of unknownHosts) report("android-filter", "info", `${activity}: can't read the value of ${host}`, "Give the domain on the command line to check it.", place);
    if (section.results.length === before) complete += 1;
  }
  if (complete) report("android-filter", "pass", complete === 1 ? "The link filter is complete" : `${complete} link filters are complete`);
}

/** Reports which of the project's apps the hosted file lists. */
function compareApps({ apps, listed, check, label, report }) {
  const found = apps.filter((app) => listed.includes(app));
  const missing = apps.filter((app) => !listed.includes(app));
  if (found.length) report(check, "pass", `Lists ${names(found)}`);
  for (const app of missing) {
    const status = found.length ? "warning" : "error";
    report(check, status, `${app} isn't listed${found.length ? ", so its links open the browser" : ""}`, label);
  }
}

async function checkDomain(domain, wanted, options) {
  const { local, project, fingerprint, link } = options;
  const load = (name) => (local ? readLocal(local, name) : download(`https://${domain}/.well-known/${name}`, options));
  const sections = [];
  const files = {};
  const [apple, android, cached] = await Promise.all([
    wanted.ios && load(APPLE_FILE),
    wanted.android && load(ANDROID_FILE),
    wanted.ios && !local && options.cdn !== false && download(CDN + domain, options),
  ]);

  if (apple) {
    const section = new Section(`${domain} · iOS`);
    const { report } = section;
    files.ios = checkAppleFile(apple, report);
    if (files.ios && !section.failed) report("apple-file", "pass", `The file is correct and lists ${plural(files.ios.appIDs.length, "app")}`);
    if (files.ios && wanted.iosApps.length) {
      compareApps({ apps: wanted.iosApps, listed: files.ios.appIDs, check: "ios-app-id", label: "Add this app ID to 'appIDs' in the file.", report });
    }
    if (cached && files.ios) checkCache(apple, cached, report);
    sections.push(section);
  }
  if (android) {
    const section = new Section(`${domain} · Android`);
    const { report } = section;
    files.android = checkAndroidFile(android, report);
    if (files.android && !section.failed) report("android-file", "pass", `The file is correct and lists ${plural(files.android.size, "app")}`);
    if (files.android && wanted.androidApps.length) {
      const listed = [...files.android.keys()];
      const variants = wanted.androidVariants.filter((id) => listed.includes(id));
      compareApps({ apps: [...wanted.androidApps, ...variants], listed, check: "android-package", label: "Add a statement for this package to the file.", report });
    }
    if (files.android && fingerprint) checkFingerprint(files.android, wanted.androidApps, fingerprint, report);
    sections.push(section);
  }
  if (!project && apple && android && sections.filter((section) => section.failed).length === 1) softenMissing(sections);
  if (link && new URL(link).hostname === domain) {
    const broken = [["iOS", files.ios], ["Android", files.android]].filter(([name, file]) => (!file || name === "Android") && sections.some((section) => section.failed && section.title.endsWith(name)));
    sections.push(checkLink(link, files, wanted, project, broken.map(([name]) => name)));
  }
  return sections;
}

/** A site with only one app is fine, so a single missing file is a note. */
function softenMissing(sections) {
  const [result, ...others] = sections.find((section) => section.failed).results;
  if (others.length || result.message !== "The file is missing") return;
  result.status = "info";
  result.fix = `Ignore this if you have no ${result.check === "apple-file" ? "iOS" : "Android"} app. ${result.fix}`;
}

function checkCache(origin, cached, report) {
  const fix = "Apple refreshes its copy about once a day. Phones use that copy, so wait, then reinstall the app.";
  if (cached.error) report("apple-cdn", "info", `Can't reach Apple's cache: ${cached.error}`);
  else if (cached.status !== 200) report("apple-cdn", "warning", "Apple hasn't cached this file yet", fix);
  else {
    const same = JSON.stringify(parseJson(cached.body).value) === JSON.stringify(parseJson(origin.body).value);
    if (same) report("apple-cdn", "pass", "Apple's cached copy is up to date");
    else report("apple-cdn", "warning", "Apple still has an older copy of the file", fix);
  }
}

function checkFingerprint(apps, wanted, fingerprint, report) {
  const expected = normalizeFingerprint(fingerprint);
  const names = wanted.length ? wanted.filter((name) => apps.has(name)) : [...apps.keys()];
  const match = names.find((name) => apps.get(name).some((item) => normalizeFingerprint(item) === expected));
  if (match) report("android-fingerprint", "pass", `Your certificate is listed for ${match}`);
  else report("android-fingerprint", "error", "Your certificate isn't listed", "Add it to the file. Apps from Google Play use the certificate under App signing in Play Console.");
}

function checkLink(link, files, wanted, project, broken) {
  const section = new Section(link);
  const { report } = section;
  if (files.ios) {
    const apps = wanted.iosApps.length ? wanted.iosApps.filter((app) => files.ios.appIDs.includes(app)) : files.ios.appIDs;
    const results = apps.map((app) => ({ app, ...matchApple(files.ios, app, link) }));
    const opened = results.filter((result) => result.opens).map((result) => result.app);
    if (opened.length) report("link-ios", "pass", `Opens ${names(opened)}`);
    else if (results.length) {
      const { app, rule } = results[0];
      const why = rule === undefined ? "no rule matches it" : `it's excluded by ${JSON.stringify(rule)}`;
      report("link-ios", "error", `Doesn't open ${app}: ${why}`, rule === undefined ? "Add this path to the app's rules in the file." : "Move or change that rule; the first match decides.");
    }
  }
  if (files.android && project) {
    const filters = project.android.filters.filter((filter) => filterMatches(filter, link));
    const usable = filters.filter((filter) => filter.exported === "true" && !missingParts(filter).length);
    const verified = usable.find((filter) => filter.autoVerify);
    const [place] = [usable[0] ?? filters[0]].filter(Boolean).map(({ path, line }) => ({ path, line }));
    if (filters.length && !usable.length) report("link-android", "error", `${filters[0].activity} matches, but the filter can't be used`, "Fix the problems listed under Android project.", place);
    else if (verified && !broken.includes("Android")) report("link-android", "pass", `Opens ${verified.activity}`, null, { path: verified.path, line: verified.line });
    else if (filters.length && !verified) report("link-android", "error", `${filters[0].activity} matches, but the filter isn't verified`, 'Add android:autoVerify="true" to it.', place);
    else if (!filters.length) report("link-android", "error", "No intent filter matches this link", "Check the host and path in AndroidManifest.xml.");
  } else if (files.android && !broken.includes("Android")) {
    report("link-android", "info", `Verified for ${names([...files.android.keys()])}`, "Add --project to check the path against the app's intent filters.");
  }
  for (const [platform, name] of [["ios", "iOS"], ["android", "Android"]]) {
    const answered = section.results.some((result) => result.check === `link-${platform}`);
    if (broken.includes(name) && !answered) report(`link-${platform}`, "info", `Can't open the ${name} app until its file is fixed`);
  }
  return section;
}

const applinks = (entitlements) =>
  entitlements.flatMap(({ domains, appIDs }) =>
    domains
      .filter(({ text }) => text.startsWith("applinks:"))
      .map(({ text }) => ({ domain: text.slice("applinks:".length).split("?")[0].replace(/^\*\./, "").toLowerCase(), appIDs }))
      .filter(({ domain }) => HOST.test(domain)),
  );

/** Returns the sections of a full check-up. */
export async function diagnose({ target, projectPath, platform, ...options }) {
  const link = target && /^https?:\/\//i.test(target) ? target : null;
  const only = target ? (link ? new URL(link).hostname : target.toLowerCase()) : null;
  const project = projectPath ? readProject(projectPath) : null;
  const sections = [];
  const uses = { ios: platform !== "android", android: platform !== "ios" };

  const iosLinks = project && uses.ios ? applinks(project.ios.entitlements) : [];
  const filters = project && uses.android ? project.android.filters.filter((filter) => filter.autoVerify) : [];
  const androidHosts = filters.flatMap((filter) => filter.hosts).map((host) => host.replace(/^\*\.?/, "").toLowerCase()).filter((host) => HOST.test(host));
  if (iosLinks.length || (project && uses.ios && project.ios.entitlements.length)) {
    const section = new Section("iOS project");
    checkIosProject(project.ios, section);
    sections.push(section);
  }
  if (project && uses.android && project.android.filters.length) {
    const section = new Section("Android project");
    checkAndroidProject(project.android, section);
    if (section.results.length) sections.push(section);
  }

  const all = unique([...iosLinks.map((item) => item.domain), ...androidHosts]);
  const closed = all.filter(isClosed);
  if (closed.length) {
    const section = new Section("Closed services");
    for (const domain of closed) section.report("closed-service", "warning", `${domain} uses Firebase Dynamic Links, which shut down in August 2025`, "Remove it from the app and use your own domain.");
    sections.push(section);
  }
  const domains = only ? [only] : all.filter((domain) => !isClosed(domain));
  const ids = project?.android.apps ?? [];
  const checked = await Promise.all(
    domains.map((domain) => {
      const iosApps = unique(iosLinks.filter((item) => item.domain === domain).flatMap((item) => item.appIDs));
      const usedByIos = iosLinks.some((item) => item.domain === domain);
      const usedByAndroid = filters.some((filter) => filter.hosts.some((host) => hostMatches(host, domain) || host.replace(/^\*\.?/, "") === domain));
      const known = usedByIos || usedByAndroid;
      const wanted = {
        ios: uses.ios && (usedByIos || !known),
        android: uses.android && (usedByAndroid || !known),
        iosApps,
        androidApps: usedByAndroid ? unique(ids.flatMap((app) => app.ids)) : [],
        androidVariants: usedByAndroid ? unique(ids.flatMap((app) => app.variants)) : [],
      };
      return checkDomain(domain, wanted, { ...options, project, link });
    }),
  );
  return { sections: [...sections, ...checked.flat()].map(({ title, results }) => ({ title, results })), domains };
}

export const isDomain = (text) => HOST.test(text);
