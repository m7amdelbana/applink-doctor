import assert from "node:assert/strict";
import { test } from "node:test";
import { android, APP, apple, problems, run, SHA256, website, withFiles } from "./helpers.js";

const ios = (file, cdn) => problems(["example.com", "--platform", "ios"], website({ ios: file, ...(cdn && { cdn }) }));
const droid = (file) => problems(["example.com", "--platform", "android"], website({ droid: file }));

test("a healthy website", async () => {
  const { code, output, requests } = await run(["example.com"]);
  assert.equal(code, 0);
  assert.match(output, /Everything looks healthy\.$/);
  assert.deepEqual(requests.sort(), [
    "https://app-site-association.cdn-apple.com/a/v1/example.com",
    "https://example.com/.well-known/apple-app-site-association",
    "https://example.com/.well-known/assetlinks.json",
  ]);
});

test("files that can't be downloaded", async () => {
  for (const file of [{ status: 301, location: "https://www.example.com/x" }, { status: 404 }, { status: 403 }, { error: "ENOTFOUND" }, { error: "CERT_HAS_EXPIRED" }]) {
    assert.deepEqual(await ios(file), ["error apple-file"]);
    assert.deepEqual(await droid(file), ["error android-file"]);
  }
  assert.match((await run(["example.com"], website({ ios: { error: "CERT_HAS_EXPIRED" } }))).output, /certificate has expired/);
});

test("one missing file is only a note", async () => {
  assert.deepEqual(await problems(["example.com"], website({ droid: { status: 404 } })), ["info android-file"]);
  assert.deepEqual(await problems(["example.com"], website({ ios: { status: 404 } })), ["info apple-file"]);
  assert.deepEqual(await problems(["example.com"], website({ ios: { status: 404 }, droid: { status: 404 } })), ["error apple-file", "error android-file"]);
});

test("content of Apple's file", async () => {
  assert.deepEqual(await ios({ body: "<!doctype html>" }), ["error apple-json"]);
  assert.deepEqual(await ios({ body: JSON.stringify(apple()), type: "text/plain" }, apple()), ["warning apple-content-type"]);
  assert.deepEqual(await ios({ webcredentials: { apps: [APP] } }), ["error apple-apps"]);
  assert.deepEqual(await ios(apple([])), ["error apple-apps"]);
  assert.deepEqual(await ios(apple([{ appIDs: ["com.example.shop"], components: [{ "/": "*" }] }])), ["error apple-apps"]);
  assert.deepEqual(await ios(apple([{ appID: APP }])), ["error apple-apps"]);
  assert.deepEqual(await ios(apple([{ appIDs: [APP], components: ["/buy/*"] }])), ["error apple-apps"]);
  assert.deepEqual(await ios(apple([{ appID: APP, paths: ["*"] }])), []);
  assert.deepEqual(await ios(apple([{ appIDs: [APP], components: [{ "/": "/*", comment: "x".repeat(140_000) }] }])), ["error apple-size"]);
});

test("Apple's cached copy", async () => {
  assert.deepEqual(await ios(apple(), { status: 404 }), ["warning apple-cdn"]);
  assert.deepEqual(await ios(apple(), apple([{ appID: APP, paths: ["/old"] }])), ["warning apple-cdn"]);
  assert.deepEqual(await ios(apple(), { error: "ENOTFOUND" }), ["info apple-cdn"]);
  assert.equal((await run(["example.com", "--no-cdn"])).requests.length, 2);
});

test("content of Android's file", async () => {
  assert.deepEqual(await droid({ body: "[" }), ["error android-json"]);
  assert.deepEqual(await droid({ body: JSON.stringify(android()), type: "text/plain" }), ["error android-content-type"]);
  assert.deepEqual(await droid({ a: 1 }), ["error android-apps"]);
  assert.deepEqual(await droid([]), ["error android-apps"]);
  assert.deepEqual(await droid(android("com.example.shop", [])), ["error android-fingerprint"]);
  assert.deepEqual(await droid(android("com.example.shop", [SHA256.toLowerCase()])), ["error android-fingerprint"]);
  assert.match((await run(["example.com"], website({ droid: android("a.b", [SHA256.slice(0, 59)]) }))).output, /is a SHA-1 fingerprint/);
});

test("your own certificate", async () => {
  const check = (fingerprint) => problems(["example.com", "--platform", "android", "--fingerprint", fingerprint]);
  assert.deepEqual(await check(SHA256.replace(/:/g, "").toLowerCase()), []);
  assert.deepEqual(await check("CD".repeat(32)), ["error android-fingerprint"]);
});

test("files that aren't deployed yet", () =>
  withFiles({ ".well-known/apple-app-site-association": apple(), "assetlinks.json": android("com.example.shop", ["nope"]) }, async (root) => {
    assert.deepEqual(await problems(["example.com", "--local", root]), ["error android-fingerprint"]);
    assert.equal((await run(["example.com", "--local", root])).requests.length, 0);
  }));

test("unexpected shapes never crash", async () => {
  const odd = [null, 1, "x", [], {}, [null], [1], { a: null }];
  for (const value of odd) {
    for (const file of [value, { applinks: value }, apple(value), apple([value]), apple([{ appIDs: value, components: value, paths: value, defaults: value }]), apple(undefined, { substitutionVariables: value, defaults: value })]) {
      await run(["https://example.com/a?b=c"], website({ ios: { body: JSON.stringify(file) }, droid: { body: JSON.stringify(file) } }));
    }
    for (const file of [[value], [{ relation: value, target: value }], android(value, value)]) await run(["example.com"], website({ droid: { body: JSON.stringify(file) } }));
  }
});
