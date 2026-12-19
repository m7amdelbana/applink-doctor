/** Reads link settings from iOS and Android projects without building them. */

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseXml, plistValue, walk } from "./xml.js";

const SKIPPED = new Set(["Pods", "Carthage", "DerivedData", "SourcePackages", "node_modules", "build", "vendor", "dist"]);
const PATH_KINDS = ["path", "pathPrefix", "pathSuffix", "pathPattern", "pathAdvancedPattern"];

function listFiles(root) {
  const files = [];
  const visit = (folder) => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !SKIPPED.has(entry.name) && !/\.(?:x?cframework|framework|bundle)$/.test(entry.name)) visit(path);
      } else if (entry.isFile()) files.push(path);
    }
  };
  visit("");
  return files;
}

const COMMENTS = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g;
const stripComments = (text) => text.replace(COMMENTS, (all, string) => string ?? " ");
const unquote = (text) => text.trim().replace(/^"(.*)"$/, "$1");

/** Returns { entitlements path in lowercase: Set of app IDs }. Macs ignore letter case in paths. */
function readXcode(files, read) {
  const targets = new Map();
  targets.unknown = files.some((file) => file.endsWith(".xcconfig") && /CODE_SIGN_ENTITLEMENTS/.test(read(file)));
  if (!files.some((file) => file.endsWith(".xcodeproj/project.pbxproj"))) targets.unknown = true;
  for (const path of files.filter((file) => file.endsWith(".xcodeproj/project.pbxproj"))) {
    const root = path.split("/").slice(0, -2).join("/");
    const text = read(path);
    const setting = (block, name) => {
      const match = new RegExp(`^\\s*"?${name}(?:\\[[^\\]]*\\])?"?\\s*=\\s*(.+);$`, "m").exec(block);
      return match && unquote(match[1]);
    };
    const teams = new Set([...text.matchAll(/\bDEVELOPMENT_TEAM(?:\[[^\]]*\])?"?\s*=\s*"?([A-Z0-9]{10})\b/g)].map((match) => match[1]));
    for (const [, block] of text.matchAll(/buildSettings = \{((?:(?!buildSettings)[\s\S])*?)\n[ \t]*\};/g)) {
      const entitlements = setting(block, "CODE_SIGN_ENTITLEMENTS")?.replace(/^\$[({](?:SRCROOT|PROJECT_DIR)[)}]\//, "");
      if (!entitlements) continue;
      if (/\$[({]/.test(entitlements)) {
        targets.unknown = true;
        continue;
      }
      const file = (root ? `${root}/${entitlements}` : entitlements).toLowerCase();
      if (!targets.has(file)) targets.set(file, new Set());
      const bundle = setting(block, "PRODUCT_BUNDLE_IDENTIFIER");
      const team = setting(block, "DEVELOPMENT_TEAM") || (teams.size === 1 ? [...teams][0] : null);
      if (bundle && team && !/[$]/.test(bundle + team)) targets.get(file).add(`${team}.${bundle}`);
    }
  }
  return targets;
}

function readIos(files, read) {
  const targets = readXcode(files, read);
  const entitlements = [];
  for (const path of files.filter((file) => file.endsWith(".entitlements"))) {
    const root = parseXml(read(path));
    const list = root && plistValue(root, "com.apple.developer.associated-domains");
    if (!list?.children.length) continue;
    const domains = list.children.map((node) => ({ text: node.text.trim(), line: node.line }));
    entitlements.push({ path, domains, used: targets.unknown || targets.has(path.toLowerCase()), appIDs: [...(targets.get(path.toLowerCase()) ?? [])] });
  }
  const code = { app: false, scene: false, swiftUI: false, sceneDelegate: null, coldLaunch: false };
  if (entitlements.length) {
    for (const path of files.filter((file) => /\.(?:swift|mm?)$/.test(file))) {
      const text = stripComments(read(path));
      code.app ||= /func\s+application\s*\([^)]{0,500}\bcontinue\s+\w+\s*:\s*NSUserActivity|application:[^;{]{0,500}continueUserActivity:/.test(text);
      code.scene ||= /func\s+scene\s*\([^)]{0,500}\bcontinue\s+\w+\s*:\s*NSUserActivity|scene:[^;{]{0,500}continueUserActivity:/.test(text);
      code.swiftUI ||= /\.onOpenURL\b|\.onContinueUserActivity\b/.test(text);
      code.coldLaunch ||= /\buserActivities\b/.test(text);
      if (/:[^{:]{0,500}\bUIWindowSceneDelegate\b/.test(text)) code.sceneDelegate ??= path;
    }
  }
  code.crossPlatform = files.some((file) => /(?:^|\/)(?:pubspec\.yaml|capacitor\.config\.\w+)$/.test(file));
  return { entitlements, code };
}

const moduleOf = (path) => path.split("/src/")[0];

/** Resolves ${placeholders} and @string values. Returns [] when the value isn't known. */
function createResolver(files, read) {
  const values = new Map();
  const add = (key, value) => values.set(key, [...new Set([...(values.get(key) ?? []), value])]);
  for (const path of files.filter((file) => /(?:^|\/)build\.gradle(?:\.kts)?$/.test(file))) {
    const text = stripComments(read(path));
    if (text.includes("manifestPlaceholders")) {
      for (const [, name, value] of text.matchAll(/["']?([\w.]+)["']?\s*\]?\s*(?::|=|\bto\b)\s*["']([^"'\n]*)["']/g)) add(`\${${name}}`, value);
    }
    for (const [, name, value] of text.matchAll(/resValue\s*\(?\s*["']string["']\s*,\s*["'](\w+)["']\s*,\s*["']([^"']*)["']/g)) add(`@string/${name}`, value);
  }
  for (const path of files.filter((file) => /\/res\/values\/[^/]+\.xml$/.test(`/${file}`))) {
    for (const node of parseXml(read(path))?.children ?? []) {
      if (node.name === "string" && node.attrs.name) add(`@string/${node.attrs.name}`, node.text.trim());
    }
  }
  return (text) => (/^@string\/|\$\{/.test(text) ? (values.get(text) ?? []) : [text]);
}

function readApplicationIds(files, read) {
  const apps = [];
  for (const path of files.filter((file) => /(?:^|\/)build\.gradle(?:\.kts)?$/.test(file))) {
    const text = stripComments(read(path));
    const ids = [...text.matchAll(/\bapplicationId\b\s*(?:=|\(|\s)\s*["']([\w.]+)["']/g)].map((match) => match[1]);
    const suffixes = [...text.matchAll(/\bapplicationIdSuffix\b\s*(?:=|\(|\s)\s*["']([\w.]+)["']/g)].map((match) => match[1]);
    if (ids.length) apps.push({ path, ids: [...new Set(ids)], variants: [...new Set(ids.flatMap((id) => suffixes.map((suffix) => id + suffix)))] });
  }
  return apps;
}

function readAndroid(files, read) {
  const filters = [];
  const resolve = createResolver(files, read);
  for (const path of files.filter((file) => /\/src\/(?!test|androidTest)\w+\/AndroidManifest\.xml$/.test(`/${file}`))) {
    const root = parseXml(read(path));
    if (!root) continue;
    for (const activity of walk(root)) {
      if (activity.name !== "activity" && activity.name !== "activity-alias") continue;
      for (const node of activity.children.filter((child) => child.name === "intent-filter")) {
        const names = (tag) => node.children.filter((child) => child.name === tag).map((child) => child.attrs["android:name"] ?? "");
        const data = node.children.filter((child) => child.name === "data");
        const all = (name) => data.map((item) => item.attrs[`android:${name}`]).filter((value) => value !== undefined);
        const schemes = [...new Set(all("scheme").flatMap(resolve))];
        if (!schemes.some((scheme) => scheme === "http" || scheme === "https")) continue;
        const raw = all("host");
        filters.push({
          path,
          line: node.line,
          module: moduleOf(path),
          activity: basename((activity.attrs["android:name"] ?? "").replace(/\./g, "/")) || "activity",
          exported: activity.attrs["android:exported"],
          autoVerify: node.attrs["android:autoVerify"] === "true",
          actions: names("action"),
          categories: names("category"),
          schemes,
          hosts: [...new Set(raw.flatMap(resolve))],
          unknownHosts: raw.filter((host) => !resolve(host).length),
          paths: PATH_KINDS.flatMap((kind) => all(kind).flatMap((value) => resolve(value).map((item) => ({ kind, value: item })))),
        });
      }
    }
  }
  return { filters, apps: readApplicationIds(files, read) };
}

export function readProject(root) {
  const files = listFiles(root);
  const read = (path) => readFileSync(join(root, path), "utf8");
  return { ios: readIos(files, read), android: readAndroid(files, read) };
}
