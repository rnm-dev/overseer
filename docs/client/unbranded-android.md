# Unbranded Android build ("Console")

A white-label build of the Flutter client with no Overseer branding: it is
called "Console", uses neutral icons and splash, and carries its own Android
identity so it never collides with the branded app.

## Identity — always `dev.console.andy`

| Flavor | Application ID | Launcher name |
| --- | --- | --- |
| `prod` | `dev.console.andy` | Console |
| `dev` | `dev.console.andy.dev` | Console |

**Every unbranded build must use this application ID.** Never build or
install the unbranded app as `org.ovrseer.app` (that is the branded Overseer
app). A changed ID is a different app to Android: the install does not
upgrade the existing one and starts with no saved connections or sign-in.

Where it is set, on the `unbranded-client` branch:

- `apps/client/android/app/build.gradle.kts` — `applicationId = "dev.console.andy"`
  (the `dev` flavor adds `.dev`);
- `apps/client/android/app/google-services.json` and
  `apps/client/android/app/src/dev/google-services.json` — `package_name`
  must match, or the Google Services Gradle plugin fails the build.

The Kotlin `namespace` and the `MainActivity` package stay `org.ovrseer.app`;
only the application ID changes. To launch from adb:
`adb shell am start -n dev.console.andy/org.ovrseer.app.MainActivity`.

Push: the Firebase project (`overseer-9fe46`) has no Android app registered
for `dev.console.andy` yet — the config files reuse the branded app's client
entry with the package name edited. Register `dev.console.andy` in Firebase
and replace both files with the downloaded config before relying on push.

## Where it lives

- Worktree: `~/Projects/overseer-unbranded`, branch `unbranded-client`.
- Debranding: app name, icons, splash, logo, strings, and the "Add server"
  field starts empty (no pre-filled server URL).
- Keeping it current: commit work on the branch, then `git merge master`.
  Shared client features (such as file links) reach Console only this way.
  The Peon home page, its test and its golden conflict every time, because
  master carries an older copy of the unbranded tab bar (b62fe4c8). Keep the
  unbranded side, and keep the debranded strings in `signoff_repository.dart`.
  About 37 tests already fail on the branch (branding and sign-in
  expectations). Compare failures against the pre-merge commit, not against
  zero.

## Peon page is the home screen

- Opening a Peon replaces the navigation stack (`context.goNamed('peon')`):
  no back button, and system back leaves the app.
- The Peon page shows a bottom tab bar with the web Peon menu: Sessions,
  Projects, Sign-offs, Stats and Settings (the last two owner-only).
- Navbar: the selected tab's name on the left; the Peon's name, its online
  light and the kebab menu on the right. Lists have no section header rows;
  New session and New project are FABs on their tabs.
- Tabs: Dashboard (first, default), Sessions, Projects, Tasks, Sign-offs.
  Tasks shows only while the Peon has `tasksEnabled` on. Settings is not a
  tab: owners open it from the kebab menu as its own page. Usage statistics
  are not shown; Settings → Agent has compact Codex/Claude limit cards,
  Default agent and Soul.
- Tasks (`features/tasks`, OVSR-626) is browse-and-view only. With one
  task project it shows that board straight away, otherwise the projects
  with their open counts. A board is one swipeable column per status,
  titled with the status and its count, narrow enough that the next column
  peeks in; a card opens the task (status, assignee, linked sessions,
  description). Refreshed on open and on pull-down. A session whose
  task-project board names it in some task's `sessions` gets a kanban icon
  beside the files icon (one task opens, several are listed). A `sessions`
  entry's prefix is ignored (`fk/<uuid>` is the session `<uuid>`): agents
  write project keys there, not only Peon ids.
- Every go_router route builds an explicit `MaterialPage` (`app/app.dart`,
  `_materialPage`); go_router had settled on `NoTransitionPage`, so no page
  animated. Android pages slide with `FadeForwardsPageTransitionsBuilder`.
  Both fixes are shared client code and belong on master too.
- Dashboard is the project's admin panel in a webview (`features/dashboard`).
  Sign-in is a one-time login link the operator pastes (first visit, or Peon
  menu → "Dashboard login link"). Opening it signs the webview in; the page
  it lands on is stored per Peon as home (SharedPreferences
  `console.dashboard.v1.<workspace>/<peon>`) and the panel's session cookie
  stays in the webview, so later visits open signed in until it expires.
  Links are never minted by the app: a panel secret cannot live on a device.
- The last opened Peon is remembered per connection (`LastPeonStore`,
  SharedPreferences key `console.lastPeon.v1`, loaded in `main`), and the
  app starts on it.
- The only way out is the navbar kebab menu, a bottom sheet on an 8 pt grid
  (56 pt rows, 16 pt insets). It lists every Peon on the server with its
  light (current one checked; tapping another switches to it in place) —
  hidden when the server has a single Peon — then **Switch server**, which
  forgets the remembered Peon and opens the connection list. There is no
  route back to the Peon list.

## Build and install

```sh
cd ~/Projects/overseer-unbranded/apps/client
flutter build apk --flavor prod --release
adb install -r build/app/outputs/flutter-apk/app-prod-release.apk
```

Release builds are still signed with the debug key.
