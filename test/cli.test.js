import assert from "node:assert/strict";
import { test } from "node:test";
import { run, website, withFiles } from "./helpers.js";

const broken = () => website({ ios: { status: 404 }, droid: { status: 404 } });

test("exit codes", async () => {
  assert.equal((await run(["example.com"])).code, 0);
  assert.equal((await run(["example.com"], broken())).code, 1);
  assert.equal((await run(["example.com", "--fail-on", "never"], broken())).code, 0);
  assert.equal((await run(["example.com", "--ignore", "apple-file,android-file"], broken())).code, 0);
  const stale = () => website({ cdn: { status: 404 } });
  assert.equal((await run(["example.com"], stale())).code, 0);
  assert.equal((await run(["example.com", "--fail-on", "warning"], stale())).code, 1);
});

test("wrong usage", async () => {
  for (const args of [[], ["not a domain"], ["localhost"], ["https://"], ["a.com", "b.com"], ["a.com", "--nope"], ["a.com", "--format", "xml"], ["a.com", "--platform", "web"], ["a.com", "--ignore", "nope"], ["a.com", "--fingerprint", "AB"], ["--project", "/nowhere"], ["a.com", "--local", "/nowhere"]]) {
    const { code, errors, requests } = await run(args);
    assert.equal(code, 2, args.join(" "));
    assert.match(errors, /^applink-doctor: /);
    assert.equal(requests.length, 0);
  }
  await withFiles({ "a.txt": "" }, async (root) => assert.match((await run(["--project", root])).errors, /no app links/));
});

test("a link can be given without https", async () => {
  assert.match((await run(["example.com/buy/1"])).output, /Opens ABCDE12345\.com\.example\.shop/);
  assert.equal((await run(["https://example.com/"])).requests.length, 3);
});

test("domains in other alphabets", async () => {
  for (const target of ["مثال.com", "https://مثال.com/"]) {
    const { requests } = await run([target]);
    assert.ok(requests.includes("https://xn--mgbh0fb.com/.well-known/assetlinks.json"), target);
  }
});

test("a broken file leaves the link undecided", async () => {
  const { output } = await run(["https://example.com/a"], broken());
  assert.match(output, /Can't open the iOS app until its file is fixed/);
  assert.match(output, /Can't open the Android app until its file is fixed/);
  assert.doesNotMatch((await run(["https://example.com/a"], website({ droid: { status: 404 } }))).output, /until its file/);
});

test("GitHub output", async () => {
  const { output } = await run(["example.com", "--format", "github"], broken());
  assert.match(output, /^::error title=apple-file::example\.com · iOS: The file is missing%0AAdd it at https:/);
});
