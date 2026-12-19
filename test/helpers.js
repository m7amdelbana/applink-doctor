import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main } from "../src/cli.js";

export const APP = "ABCDE12345.com.example.shop";
export const SHA256 = Array(32).fill("AB").join(":");
export const apple = (details = [{ appIDs: [APP], components: [{ "/": "/*" }] }], more = {}) => ({ applinks: { details, ...more } });
export const android = (packageName = "com.example.shop", fingerprints = [SHA256]) => [
  { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: fingerprints } },
];

/** A pretend internet. Values are JSON, or { status, body, type, location, error }. */
export function website({ ios = apple(), droid = android(), cdn = ios } = {}) {
  const requests = [];
  const fetch = async (url) => {
    requests.push(url);
    const file = url.includes("cdn-apple.com") ? cdn : url.endsWith("assetlinks.json") ? droid : ios;
    const isResponse = file?.status || file?.error || typeof file?.body === "string";
    const { status = 200, body = JSON.stringify(file), type = "application/json", location, error } = isResponse ? { body: "", ...file } : {};
    if (error) throw Object.assign(new TypeError("fetch failed"), { cause: { code: error } });
    return new Response(body, { status, headers: { "content-type": type, ...(location && { location }) } });
  };
  return { fetch, requests };
}

export function withFiles(files, use) {
  const root = mkdtempSync(join(tmpdir(), "applink-doctor-"));
  const clean = () => rmSync(root, { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return Promise.resolve(use(root)).finally(clean);
}

export async function run(args, site = website()) {
  const output = [];
  const errors = [];
  const code = await main(args, { fetch: site.fetch, print: (line) => output.push(line), printError: (line) => errors.push(line) });
  return { code, output: output.join("\n"), errors: errors.join("\n"), requests: site.requests };
}

/** Returns "status check" for every result that didn't pass. */
export async function problems(args, site) {
  const { output, errors } = await run([...args, "--format", "json"], site);
  if (errors) throw new Error(errors);
  const results = JSON.parse(output).sections.flatMap((section) => section.results);
  return results.filter((result) => result.status !== "pass").map((result) => `${result.status} ${result.check}`);
}

export const pbxproj = (settings) =>
  settings
    .map((items) => `\t\tX = {\n\t\t\tbuildSettings = {\n${Object.entries(items).map(([key, value]) => `\t\t\t\t${key} = ${value};`).join("\n")}\n\t\t\t};\n\t\t};`)
    .join("\n");

const scene = `class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  func scene(_ s: UIScene, willConnectTo x: UISceneSession, options o: UIScene.ConnectionOptions) { open(o.userActivities) }
  func scene(_ s: UIScene, continue userActivity: NSUserActivity) {}
}`;

export const iosProject = ({ domains = ["applinks:shop.example.com"], swift = scene, settings = {}, more = [] } = {}) => ({
  "App.xcodeproj/project.pbxproj": pbxproj([
    { CODE_SIGN_ENTITLEMENTS: '"App/App.entitlements"', DEVELOPMENT_TEAM: "ABCDE12345", PRODUCT_BUNDLE_IDENTIFIER: "com.example.shop", ...settings },
    ...more,
  ]),
  "App/App.entitlements": `<?xml version="1.0"?>\n<plist version="1.0"><dict><key>com.apple.developer.associated-domains</key><array>\n${domains.map((domain) => `<string>${domain}</string>`).join("\n")}\n</array></dict></plist>`,
  "App/SceneDelegate.swift": swift,
});

const PARTS = `<action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/>`;

export const androidProject = ({
  data = '<data android:scheme="https" android:host="shop.example.com"/>',
  parts = PARTS,
  filter = 'android:autoVerify="true"',
  activity = 'android:name=".MainActivity" android:exported="true"',
  gradle = 'android { defaultConfig { applicationId "com.example.shop" } }',
} = {}) => ({
  "app/build.gradle": gradle,
  "app/src/main/AndroidManifest.xml": `<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application>\n<activity ${activity}>\n<intent-filter ${filter}>${parts}${data}</intent-filter></activity></application></manifest>`,
});
