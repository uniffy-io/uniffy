# Store builds (TestFlight and Play closed testing)

How to turn `src/mobile` into a signed production build on both stores. The binaries are compiled by
EAS Build on Expo's infrastructure, so nothing here needs Xcode or an Android SDK on your machine -
only the `eas` CLI and the three accounts. Follow **One-time** once per account, then **Each
release** for every build.

The end state: `eas build --auto-submit` puts the iOS build in **TestFlight** and the Android build
in the Play **closed testing** track. Promotion to a public App Store release and to Play production
is left as a manual step in App Store Connect and the Play Console, by design.

## Reference values

| Thing | Value |
|---|---|
| App bundle id / package | `com.uniffy.app` |
| Broadcast extension bundle id | `com.uniffy.app.broadcast` |
| App Group | `group.io.uniffy.app` |
| EAS build profiles | `preview` (internal), `production` (store) (`eas.json`) |
| Play track for closed testing | `alpha` (`submit.production.android.track`) |
| Node / pnpm on the builder | `24.22.2` / `11.20.0`, pinned in `eas.json`; keep pnpm equal to `packageManager` in the root `package.json` |

## What is never committed

`eas.json` holds no secrets: no Apple ID, no team id, no key paths. Every credential lives on the
EAS credentials service, keyed to the Expo project, and is fetched by the builder at build time. The
iOS signing certificate, the Android keystore, the App Store Connect API key and the Google Play
service-account key are all stored there, never in the repo. `src/mobile/.gitignore` additionally
blocks `credentials.json`, `credentials/` and `*service-account*.json` in case you keep a local copy.

Run `./manage.py gitleaks` before pushing if you have handled key files in the working tree.

## One-time: Expo

1. Install the CLI and sign in to the Expo account that will own the project:

   ```bash
   npm install --global eas-cli@28.5.0
   eas login
   eas whoami
   ```

2. Link the repo to an EAS project. This writes `owner` and `extra.eas.projectId` into `app.json` -
   both are public identifiers, so commit that change:

   ```bash
   cd src/mobile
   eas init
   ```

3. Confirm the config resolves, including the broadcast extension that
   `@bacons/apple-targets` registers for credential provisioning:

   ```bash
   npx expo config --type introspect | grep -A 12 appExtensions
   ```

   You should see `com.uniffy.app.broadcast` with the `group.io.uniffy.app` App Group. If that
   block is missing, EAS will not provision the extension and the iOS build fails at signing.

## One-time: Apple

A paid **Apple Developer Program** membership is required. The broadcast extension needs an App
Group, which a free Personal Team cannot provision.

1. In [App Store Connect](https://appstoreconnect.apple.com), create the app record: **Apps**, **+**,
   **New App**, platform iOS, bundle id `com.uniffy.app`. If the bundle id is not offered, register
   it first under **Certificates, Identifiers & Profiles**, **Identifiers**.
2. Create an **App Store Connect API key** with the **App Manager** role under **Users and Access**,
   **Integrations**, **App Store Connect API**. Download the `.p8` once - Apple does not offer it
   again.
3. Hand the key to EAS so builds and submissions are non-interactive from then on:

   ```bash
   cd src/mobile
   eas credentials --platform ios
   ```

   Choose the `production` profile, then **App Store Connect API Key**, **Add a new key** (or upload
   the one you downloaded). While you are in this menu, let EAS set up the **Distribution
   Certificate** and **Provisioning Profile** for both `com.uniffy.app` and
   `com.uniffy.app.broadcast` - it offers each target in turn.
4. Delete your local copy of the `.p8` once EAS holds it.

Steps 2 and 3 can be skipped on a first run: `eas build --platform ios` offers to log in to your
Apple account and will then register the bundle ids, the App Group and both provisioning profiles
itself. The API key is what makes every later build and submission non-interactive, so set it up
before wiring CI.

Optional, and needed only for non-interactive CI submission: once the app record exists, read its
**Apple ID** number from App Store Connect (**App Information**, **General Information**) and add it
to `eas.json` as `submit.production.ios.ascAppId`. It is not a secret - it appears in the public App
Store URL - and it lets `eas submit` skip the app-lookup step.

## One-time: Google

A **Google Play Console** developer account is required (one-off registration fee).

1. In the [Play Console](https://play.google.com/console), **Create app** with package name
   `com.uniffy.app`.
2. Create the service account that lets EAS upload on your behalf:
   - Play Console, **Setup**, **API access**, link or create a Google Cloud project.
   - In Google Cloud, create a service account, then **Keys**, **Add key**, **JSON**. Download it.
   - Back in the Play Console, **Users and permissions**, **Invite new users**, enter the service
     account email, and grant **Release apps to testing tracks** plus **Release to production**
     (account-level or scoped to this app).
3. Upload the JSON key to EAS and then delete the local file:

   ```bash
   cd src/mobile
   eas credentials --platform android
   ```

   Choose the `production` profile, then **Google Service Account**, **Manage your Google Service
   Account Key for Play Store submissions**. The upload **keystore** is separate and is offered
   automatically by the first `eas build --platform android`; accept the generated one.
4. **Upload the first AAB by hand.** The Play Developer API cannot create a brand-new app's first
   release, so build once (step 1 of *Each release*), download the `.aab` from the build page, and
   upload it in the Play Console under **Testing**, **Closed testing**, **Create new release**.
   Every later release goes through `eas submit`.
5. Fill in the Play Console requirements that block any release regardless of tooling: the **Data
   safety** form, a **privacy policy** URL (the app requests camera and microphone), the
   **foreground service** declaration (the app declares `FOREGROUND_SERVICE_MEDIA_PROJECTION` for
   screen sharing during calls), and the content rating and target-audience questionnaires.

## Each release

Versioning is remote: `cli.appVersionSource` is `remote`, so EAS owns `versionCode` and
`buildNumber` and `autoIncrement` bumps them per build. The user-facing version stays
`expo.version` in `app.json` - bump that by hand when the release deserves a new number, and commit
it.

Build both platforms and send them straight to the stores:

```bash
cd src/mobile
eas build --platform all --profile production --auto-submit
```

Or split it, which is what you want the first few times so you can inspect the artifact before it
reaches a store:

```bash
eas build --platform ios --profile production
eas build --platform android --profile production

eas submit --platform ios --profile production --latest
eas submit --platform android --profile production --latest
```

Useful while a build is in flight:

```bash
eas build:list --limit 5          # recent builds and their status
eas build:view                    # details for one build, including the artifact URL
eas submit:list --platform android
```

### Where the build lands

- **iOS.** `eas submit` uploads to App Store Connect, which runs its own processing pass (10 to 30
  minutes) and then exposes the build in **TestFlight**. Internal testers can install it right away;
  external groups need a short Beta App Review.
- **Android.** `eas submit` uploads to the `alpha` track, which is Play's **Closed testing**. The
  release goes live to the tester list on that track. If you created a *custom* closed track rather
  than using the default one, change `submit.production.android.track` in `eas.json` to that track's
  name.

### Promoting to production (manual, by you)

- **App Store.** App Store Connect, the app, **Distribution**, create or select the version, pick
  the TestFlight build under **Build**, complete the release notes and the **App Privacy** answers,
  then **Add for Review** and **Submit**.
- **Play.** Play Console, **Testing**, **Closed testing**, open the release, **Promote release**,
  target **Production**, then review and roll out. Nothing in this repo promotes automatically.

## Running it from CI

`.github/workflows/mobile-release.yml` triggers the same commands on `workflow_dispatch` with
platform, profile and a submit toggle. It needs one repository secret, `EXPO_TOKEN`, from
[expo.dev](https://expo.dev) under **Account settings**, **Access tokens**. Because the job runs
`--non-interactive`, every credential above must already be on the EAS credentials service, and iOS
submission additionally needs `ascAppId` in `eas.json`.

## Local development builds

Unchanged by any of this, and still the fastest loop: `docs/on-device-ios-dev.md` and
`docs/on-device-android-dev.md` build on your own machine with `expo run:ios` / `expo run:android`.

There is deliberately no `development` profile here. A cloud dev build is only useful with
`expo-dev-client`, which this project does not depend on - local `expo run:*` debug builds connect
to Metro directly instead. That absence is also why `eas build` prints a warning about Expo Go; it
is inaccurate for this project and harmless. Use `preview` for an installable internal build.

## Gotchas

- **The first Android build is not promotable.** See step 4 under *One-time: Google*; the API
  refuses to create an app's very first release.
- **New personal Play accounts face a closed-testing gate.** Google requires a personal (non
  organization) developer account to run a closed test with at least 12 testers opted in for 14
  continuous days before production access unlocks. Organization accounts are exempt. Plan the
  closed-testing window accordingly.
- **The monorepo is uploaded whole.** `eas build` archives from the pnpm workspace root, so the
  builder runs `pnpm install` across every workspace package, not just `uniffy-mobile`. That is
  slower but correct; the committed `pnpm-lock.yaml` and the `src/ui/patches` patch file both have
  to be present for the frozen install to succeed, which is why there is no `.easignore`.
- **`SHARP_IGNORE_GLOBAL_LIBVIPS` in `eas.json` is required.** The whole-workspace install includes
  `sharp`, a landing-site dependency. When sharp finds a system libvips on the builder it compiles
  from source and fails without `node-gyp`; the variable makes it use its prebuilt binary.
- **The Xcode 27 image and scene support go together.** `build.base.ios.image` in `eas.json` pins an
  Xcode 27 image because Apple requires the iOS 27 SDK from April 2027. Apps built with it launch on
  iOS 27 only with `ios.enableSceneSupport` (`expo-build-properties` in `app.json`), which needs
  `expo` 57.0.23 or newer. SDK 58 includes scene support, so drop the property on that upgrade.
- **Native changes need a new build.** `app.json`, `modules/`, `targets/`, or any dependency with
  native code means the store build must be rebuilt. There is no over-the-air path: `expo-updates`
  is deliberately not installed.
- **Server URL is runtime, not build-time.** The app ships pointing at `https://cloud.uniffy.io`
  and a self-hoster types their own host on the login screen, so there is no per-environment build
  and no `EXPO_PUBLIC_*` variable to set (the mobile lint rules ban them outright).
