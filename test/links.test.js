import assert from "node:assert/strict";
import { test } from "node:test";
import { filterMatches } from "../src/android.js";
import { checkAppleFile, matchApple } from "../src/apple.js";
import { android, androidProject, APP, apple, iosProject, problems, website, withFiles } from "./helpers.js";

function opens(rules, path, more = {}) {
  const entry = Array.isArray(rules) && typeof rules[0] === "string" ? { paths: rules } : { components: rules };
  const body = JSON.stringify(apple([{ appIDs: [APP], ...entry, ...more.entry }], more.file));
  return matchApple(checkAppleFile({ status: 200, local: true, body, size: 1 }, () => {}), APP, `https://example.com${path}`).opens;
}

test("Apple paths", () => {
  assert.equal(opens([{ "/": "/buy/*" }], "/buy/1"), true);
  assert.equal(opens([{ "/": "/buy/*" }], "/buy"), false);
  assert.equal(opens([{ "/": "/help/?*" }], "/help/"), false);
  assert.equal(opens([{ "/": "/item-??" }], "/item-12"), true);
  assert.equal(opens([{ "/": "/a.b" }], "/axb"), false);
  assert.equal(opens([{}], "/anything"), true);
});

test("the first matching rule decides", () => {
  const rules = [{ "/": "/buy/old*", exclude: true }, { "/": "/buy/*" }];
  assert.equal(opens(rules, "/buy/old-1"), false);
  assert.equal(opens(rules, "/buy/new"), true);
  assert.equal(opens([...rules].reverse(), "/buy/old-1"), true);
  assert.equal(opens(["NOT /buy/old*", "/buy/*"], "/buy/old-1"), false);
  assert.equal(opens(["NOT /buy/old*", "/buy/*"], "/buy/new"), true);
});

test("query and fragment", () => {
  assert.equal(opens([{ "?": { id: "????" } }], "/a?id=1234"), true);
  assert.equal(opens([{ "?": { id: "????" } }], "/a?id=123"), false);
  assert.equal(opens([{ "?": { id: "?*" } }], "/a"), false);
  assert.equal(opens([{ "?": "a=*" }], "/x?a=1&b=2"), true);
  assert.equal(opens([{ "#": "top" }], "/x#top"), true);
  assert.equal(opens([{ "#": "top" }], "/x"), false);
});

test("case, encoding and variables", () => {
  assert.equal(opens([{ "/": "/Buy" }], "/buy"), false);
  assert.equal(opens([{ "/": "/Buy", caseSensitive: false }], "/buy"), true);
  assert.equal(opens([{ "/": "/Buy" }], "/buy", { file: { defaults: { caseSensitive: false } } }), true);
  assert.equal(opens([{ "/": "/كتب", percentEncoded: false }], "/كتب"), true);
  const file = { substitutionVariables: { food: ["pizza", "past?"] } };
  assert.equal(opens([{ "/": "/$(lang)_$(region)/$(food)" }], "/ar_EG/pasta", { file }), true);
  assert.equal(opens([{ "/": "/$(lang)_$(region)/$(food)" }], "/ar_EG/soup", { file }), false);
});

test("hostile patterns finish quickly", () => {
  const start = Date.now();
  opens([{ "/": `/${"*a".repeat(200)}b` }], `/${"a".repeat(2000)}`);
  assert.ok(Date.now() - start < 1500);
});

test("Android paths", () => {
  const filter = (...paths) => ({ schemes: ["https"], hosts: ["*.example.com", "example.com"], paths: paths.map(([kind, value]) => ({ kind, value })) });
  const check = (path, ...paths) => filterMatches(filter(...paths), `https://example.com${path}`);
  assert.equal(check("/any"), true);
  assert.equal(check("/a/b", ["pathPrefix", "/a/"]), true);
  assert.equal(check("/b", ["pathPrefix", "/a/"], ["path", "/b"]), true);
  assert.equal(check("/b/", ["path", "/b"]), false);
  assert.equal(check("/shop/12/buy", ["pathPattern", "/shop/.*/buy"]), true);
  assert.equal(check("/shop+", ["pathPattern", "/shop+"]), true);
  assert.equal(check("/%E0%A4%A", ["path", "/a"]), false);
  assert.equal(filterMatches(filter(), "https://eg.example.com/"), true);
  assert.equal(filterMatches(filter(), "http://example.com/"), false);
  assert.equal(filterMatches(filter(), "https://badexample.com/"), false);
});

test("a matching filter that Android can't use", async () => {
  const link = (options, site) => withFiles(androidProject(options), (root) => problems(["https://shop.example.com/a", "--project", root, "--platform", "android"], site));
  const parts = '<action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.BROWSABLE"/>';
  assert.deepEqual(await link({ parts }), ["error android-filter", "error link-android"]);
  assert.deepEqual(await link({ activity: 'android:name=".A"' }), ["error android-exported", "error link-android"]);
  assert.deepEqual(await link({ filter: "" }), ["warning android-auto-verify", "error link-android"]);
  assert.deepEqual(await link({}, website({ droid: android("com.example.shop", ["AB"]) })), ["error android-fingerprint", "info link-android"]);
});

test("a link against a whole project", () =>
  withFiles({ ...iosProject(), ...androidProject({ data: '<data android:scheme="https" android:host="shop.example.com" android:pathPrefix="/buy/"/>' }) }, async (root) => {
    const site = () => website({ ios: apple([{ appIDs: [APP], components: [{ "/": "/buy/*" }] }]) });
    assert.deepEqual(await problems(["https://shop.example.com/buy/1", "--project", root], site()), []);
    assert.deepEqual(await problems(["https://shop.example.com/sell/1", "--project", root], site()), ["error link-ios", "error link-android"]);
  }));
