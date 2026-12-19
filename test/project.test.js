import assert from "node:assert/strict";
import { test } from "node:test";
import { android, androidProject, apple, iosProject, problems, run, website, withFiles } from "./helpers.js";

const check = (files, site, ...args) => withFiles(files, (root) => problems(["--project", root, ...args], site));

test("healthy projects", async () => {
  assert.deepEqual(await check(iosProject()), []);
  assert.deepEqual(await check(androidProject()), []);
  assert.deepEqual(await check({ ...iosProject(), ...androidProject() }), []);
});

test("only the platforms in use are checked", () =>
  withFiles(iosProject(), async (root) => {
    const { requests } = await run(["--project", root], website());
    assert.ok(!requests.some((url) => url.includes("assetlinks")));
  }));

test("associated domains", async () => {
  const domains = (...list) => check(iosProject({ domains: list }));
  assert.deepEqual(await domains("shop.example.com", "applinks:shop.example.com"), ["error ios-domain"]);
  assert.deepEqual(await domains("applinks:https://shop.example.com"), ["error ios-domain"]);
  assert.deepEqual(await domains("applinks:shop.example.com/buy"), ["error ios-domain"]);
  assert.deepEqual(await domains("applinks:*.example.com", "webcredentials:example.com"), []);
  assert.deepEqual(await domains("applinks:shop.example.com?mode=developer"), ["warning ios-developer-mode"]);
  assert.deepEqual(await domains("applinks:shop.page.link"), ["warning closed-service"]);
});

test("the result points at the line", () =>
  withFiles(iosProject({ domains: ["applinks:a.example.com", "b.example.com"] }), async (root) => {
    const { output } = await run(["--project", root, "--format", "github"]);
    assert.match(output, /::error file=.*App\/App\.entitlements,line=4,title=ios-domain::/);
  }));

test("iOS app IDs", async () => {
  const other = website({ ios: apple([{ appIDs: ["ABCDE12345.com.example.other"], components: [{}] }]) });
  assert.deepEqual(await check(iosProject(), other), ["error ios-app-id"]);
  const more = [{ CODE_SIGN_ENTITLEMENTS: "app/app.entitlements", DEVELOPMENT_TEAM: "ABCDE12345", PRODUCT_BUNDLE_IDENTIFIER: "com.example.shop.beta" }];
  assert.deepEqual(await check(iosProject({ more })), ["warning ios-app-id"]);
  assert.deepEqual(await check(iosProject({ settings: { DEVELOPMENT_TEAM: '""' }, more: [{ DEVELOPMENT_TEAM: "ABCDE12345" }] })), []);
});

test("unused entitlements", async () => {
  const settings = { CODE_SIGN_ENTITLEMENTS: "Other.entitlements" };
  assert.deepEqual(await check(iosProject({ settings })), ["warning ios-entitlements"]);
  assert.deepEqual(await check(iosProject({ settings: { CODE_SIGN_ENTITLEMENTS: '"$(NAME).entitlements"' } })), []);
  assert.deepEqual(await check({ ...iosProject({ settings }), "a.xcconfig": "CODE_SIGN_ENTITLEMENTS = App/App.entitlements" }), []);
});

test("iOS code that receives links", async () => {
  const code = (swift) => check(iosProject({ swift }));
  const delegate = "class A: UIResponder, UIWindowSceneDelegate {}";
  const appDelegate = "func application(_ a: UIApplication, continue userActivity: NSUserActivity, restorationHandler: X) {}";
  assert.deepEqual(await code("// .onOpenURL"), ["warning ios-handler"]);
  assert.deepEqual(await code("Text(a).onOpenURL { open($0) }"), []);
  assert.deepEqual(await code(appDelegate), []);
  assert.deepEqual(await code(`${appDelegate}\n${delegate}`), ["warning ios-handler"]);
  assert.deepEqual(await code(`${delegate}\nfunc scene(_ s: UIScene, continue userActivity: NSUserActivity) {}`), ["warning ios-cold-launch"]);
  assert.deepEqual(await check({ ...iosProject({ swift: "" }), "pubspec.yaml": "name: a" }), []);
});

test("comments and strings in code", async () => {
  const code = (swift) => check(iosProject({ swift }));
  assert.deepEqual(await code('let type = "image/*"\nText(a).onOpenURL { open($0) }'), []);
  assert.deepEqual(await code("/* Text(a).onOpenURL {} */"), ["warning ios-handler"]);
  const gradle = 'android { defaultConfig { applicationId "com.example.shop" // applicationId "com.example.old"\n } }';
  assert.deepEqual(await check(androidProject({ gradle })), []);
});

test("broken files finish quickly", async () => {
  const start = Date.now();
  await check({ ...iosProject({ swift: `${"/*".repeat(50_000)}` }), ...androidProject() });
  await check({ ...iosProject({ swift: "func scene(".repeat(50_000) }), "App.xcodeproj/project.pbxproj": "buildSettings = {".repeat(50_000) });
  await check({ ...iosProject(), ...androidProject(), "app/src/main/AndroidManifest.xml": "<!--".repeat(50_000) });
  assert.ok(Date.now() - start < 3000);
});

test("Android intent filters", async () => {
  const filter = (options) => check(androidProject(options));
  assert.deepEqual(await filter({ parts: '<action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.BROWSABLE"/>' }), ["error android-filter"]);
  assert.deepEqual(await filter({ activity: 'android:name=".A"' }), ["error android-exported"]);
  assert.deepEqual(await filter({ filter: "" }), ["warning android-auto-verify"]);
  const data = '<data android:scheme="https" android:host="shop.example.com"';
  assert.deepEqual(await filter({ data: `${data}/><data android:scheme="shop"/>` }), ["error android-schemes"]);
  assert.deepEqual(await filter({ data: `${data} android:pathPrefix="buy/"/>` }), ["error android-filter"]);
  assert.deepEqual(await filter({ data: '<data android:scheme="https"/>' }), ["error android-filter"]);
  assert.deepEqual(await filter({ data: '<data android:scheme="https" android:host="https://shop.example.com"/>' }), ["error android-filter"]);
});

test("Android values from Gradle and resources", async () => {
  const data = '<data android:scheme="https" android:host="${linkHost}"/>';
  const gradle = 'android { defaultConfig { applicationId "com.example.shop"; manifestPlaceholders = [linkHost: "shop.example.com"] } }';
  assert.deepEqual(await check(androidProject({ data, gradle })), []);
  assert.deepEqual(await check(androidProject({ data })), ["info android-filter"]);
  const files = androidProject({ data: '<data android:scheme="https" android:host="@string/host"/>' });
  assert.deepEqual(await check({ ...files, "app/src/main/res/values/a.xml": '<resources><string name="host">shop.example.com</string></resources>' }), []);
});

test("Android packages", async () => {
  assert.deepEqual(await check(androidProject(), website({ droid: android("com.example.other") })), ["error android-package"]);
  const gradle = 'android { defaultConfig { applicationId = "com.example.shop" }\n flavors { beta { applicationId = "com.example.beta" } }\n debug { applicationIdSuffix = ".debug" } }';
  assert.deepEqual(await check(androidProject({ gradle })), ["warning android-package"]);
});
