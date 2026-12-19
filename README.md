# applink-doctor

[![CI](https://github.com/m7amdelbana/applink-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/m7amdelbana/applink-doctor/actions/workflows/ci.yml)
![Node 18.3+](https://img.shields.io/badge/node-18.3%2B-blue)
[![MIT license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Find out why your links open the browser instead of your app.**

iOS Universal Links and Android App Links fail without any error message. This tool checks every part they need and tells you which one is wrong and how to fix it.

![Terminal output listing link problems found in the demo app and website](docs/demo.svg)

- **Both sides together:** it compares your website's files with the settings in your Xcode and Android projects
- **One exact link:** it tells you whether a link opens your app, and which rule decided
- **Apple's cached copy:** it shows when iPhones still get an old version of your file
- **Before you deploy:** it can check files from a folder
- **Nothing to set up:** no dependencies, only Node 18.3 or later, and it never changes your files

[Quick start](#quick-start) · [What it catches](#what-it-catches) · [GitHub Actions](#github-actions) · [Checks](#checks) · [Options](#options) · [Limits](#limits)

## Quick start

Check a website, with nothing to install:

```sh
npx github:m7amdelbana/applink-doctor example.com
```

Check one link:

```sh
npx github:m7amdelbana/applink-doctor "https://example.com/products/12"
```

Check an app and every domain it uses. The folder can hold an iOS project, an Android project or both:

```sh
npx github:m7amdelbana/applink-doctor --project path/to/app
```

Want to see it find problems first? Clone this repo and run:

```sh
node bin/applink-doctor.js https://shop.example.com/products/sale-1 --project examples/demo --local examples/demo/website
```

## What it catches

| Mistake | What goes wrong |
| --- | --- |
| The file redirects, for example to `www` | iOS and Android don't follow redirects, so no link opens the app |
| `shop.example.com` in the entitlements, without `applinks:` | iOS ignores the domain |
| An `exclude` rule after the rule it should limit | The first match decides, so the excluded links still open the app |
| Links handled only while the app is running | The app opens on its home screen after a cold start |
| No `DEFAULT` category in the intent filter | Android never matches the link |
| A SHA-1 fingerprint, or your upload key instead of the Play signing key | Android can't verify the app |
| A beta app or flavor missing from the website's file | Its links open the browser |
| A `page.link` domain | Firebase Dynamic Links shut down in August 2025 |

To catch a wrong signing key, give the right one with `--fingerprint`. For apps from Google Play, copy the SHA-256 value under **App signing** in Play Console.

## GitHub Actions

Check your files before they go live. In the website's repo, add `.github/workflows/app-links.yml`:

```yaml
name: App links
on: pull_request
permissions:
  contents: read
jobs:
  app-links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: m7amdelbana/applink-doctor@main
        with:
          target: https://example.com/products/12
          local: public # the folder that holds .well-known
```

In the app's repo, use `project: .` instead of `target` and `local`. Problems appear as annotations, with a table in the job summary.

| Input | Meaning |
| --- | --- |
| `target` | Domain or link to check. Optional when you set `project` |
| `project` | iOS or Android project folder to compare with the website |
| `local` | Folder with the two files, to check them before you deploy |
| `platform` | Check only `ios` or `android` |
| `fingerprint` | SHA-256 signing certificate that must be in `assetlinks.json` |
| `ignore` | Checks to skip, separated by commas |
| `fail-on` | Fail the job on `error` (default), `warning` or `never` |

On another CI system, run the command directly. It exits with `0` when the check passes, `1` when it finds problems and `2` when an option is wrong.

## Checks

Errors fail the run by default. Warnings are shown but don't fail it, unless you use `--fail-on warning`.

### Website

| Check | Severity | What must be true |
| --- | --- | --- |
| `apple-file` | error | Apple's file is reachable over HTTPS with no redirect |
| `apple-json` | error | Apple's file is valid JSON |
| `apple-size` | error | Apple's file is 128 KB or smaller |
| `apple-apps` | error | Apple's file lists apps and links in the right shape |
| `apple-content-type` | warning | Apple's file is served as JSON |
| `apple-cdn` | warning | Apple's cache has the same file as your server |
| `android-file` | error | Android's file is reachable over HTTPS with no redirect |
| `android-json` | error | Android's file is valid JSON |
| `android-content-type` | error | Android's file is served as JSON |
| `android-apps` | error | Android's file lists apps in the right shape |
| `android-fingerprint` | error | Certificate fingerprints are SHA-256 and match yours |

### iOS project

| Check | Severity | What must be true |
| --- | --- | --- |
| `ios-domain` | error | Associated domains are written correctly |
| `ios-app-id` | error | Your iOS app is listed in Apple's file |
| `ios-developer-mode` | warning | Developer mode is off for released apps |
| `ios-entitlements` | warning | The entitlements file is used by a target |
| `ios-handler` | warning | The iOS code receives links |
| `ios-cold-launch` | warning | Links work when the app isn't running yet |

### Android project

| Check | Severity | What must be true |
| --- | --- | --- |
| `android-filter` | error | Link intent filters have every required part |
| `android-auto-verify` | warning | Link intent filters ask Android to verify the domain |
| `android-schemes` | error | Verified filters contain only web links |
| `android-exported` | error | The activity can be opened from outside the app |
| `android-package` | error | Your Android app is listed in Android's file |

### Links and services

| Check | Severity | What must be true |
| --- | --- | --- |
| `closed-service` | warning | No domain belongs to a service that has shut down |
| `link-ios` | error | The link opens the iOS app |
| `link-android` | error | The link opens the Android app |

## Options

| Option | Meaning |
| --- | --- |
| `--project` | iOS or Android project to compare with the website |
| `--platform` | Check only `ios` or `android` |
| `--fingerprint` | Signing certificate that must be in `assetlinks.json` |
| `--local` | Read the files from a folder, before you deploy them |
| `--ignore` | Skip these checks, separated by commas |
| `--format` | `text` (default), `json` or `github` |
| `--fail-on` | `error` (default), `warning` or `never` |
| `--no-cdn` | Don't compare with Apple's cached copy |
| `--list-checks` | Show every check |

It requests only the two `.well-known` files on each domain, plus Apple's cached copy. Nothing from your project is sent.

## Limits

- It reads your project without building it. Values set by scripts, `.xcconfig` files or Gradle code it can't follow are skipped.
- It finds out whether your code receives links, not whether it opens the right screen.
- Android 15's dynamic rules in `assetlinks.json` aren't checked.
- Custom schemes such as `myapp://` aren't checked, because they don't use a website.
- Flutter, React Native and other cross-platform apps work, but the check for iOS code that receives links is skipped.

After fixing a problem, reinstall the app before you test, because phones read these files at install time. Also open the link from Notes or Messages; typing it in the browser's address bar never opens an app.

## Similar tools

- [yURL](https://github.com/chayev/yurl) and [Branch's AASA validator](https://branch.io/resources/aasa-validator/) check the file on your website.
- [Google's Statement List tester](https://developers.google.com/digital-asset-links/tools/generator) checks one Android app against one website.
- [mobile-rtl-lint](https://github.com/m7amdelbana/mobile-rtl-lint) and [web-rtl-lint](https://github.com/m7amdelbana/web-rtl-lint) are my checkers for Arabic and right-to-left apps.

This project also reads your app's settings, so it can find the side that's wrong.

## Contributing

Found a wrong result? [Open an issue](https://github.com/m7amdelbana/applink-doctor/issues) with the domain or the lines that caused it. For a code change, please add a test:

```sh
npm test
npm run screenshot # only if the demo output changed
```

## License

[MIT](LICENSE)
