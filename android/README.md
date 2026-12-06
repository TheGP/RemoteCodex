# Remote Codex for Android

The Android app reuses the desktop chat renderer and connects to a shared Codex server over SSH. It targets Android 10 and newer with an updated System WebView. It includes shared conversation pins, pinned messages, shortcuts, and schedules. Drafts and ordinary follow-ups are kept on the phone. File editing, image attachments, local Codex, and ZCode are outside this build.

## Build

Use JDK 17, Android SDK Platform 36, and the Android build tools. From the repository root:

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
android/gradlew -p android :app:assembleDebug
```

The debug APK is under `android/app/build/outputs/apk/debug/`. The **Android APK** workflow signs and attaches an APK and its SHA-256 checksum to an existing GitHub release. Configure the four `REMOTE_CODEX_ANDROID_*` signing secrets defined in the workflow before running it.

## Companion on the shared server

Connect the desktop app to the SSH account with **Shared Codex server** enabled. On Linux with systemd, Node.js 24, and a signed-in Codex CLI, Remote Codex installs and starts the Android companion automatically. It uses the desktop's sync database when it is on the same SSH profile. If the sync folder changes or setup fails, check the Android companion message in desktop Settings. The Android app can then connect to the same account.

### Manual setup

Use a disposable workspace and database for the first setup. Install Node.js 24 and the shared Codex daemon under the same Unix account used by the desktop client. Place the repo checkout at `~/.local/share/remote-codex-android/app`, run `npm ci --omit=dev` there, and install the supplied systemd unit to `~/.config/systemd/user/`. Adjust the Node and Codex binary paths in the unit to the installed paths.

Create `~/.config/remote-codex-android/config.json` with private permissions:

```json
{
  "desktopHost": "user@shared-server",
  "desktopPort": 22,
  "workspace": "/home/user/project",
  "database": "/home/user/.local/share/remote-codex/schedule-sync/schedules.sqlite",
  "dispatchSchedules": false
}
```

Use the exact SSH host value and port from the desktop's shared-server profile for the sync identity. On the phone, enter a DNS name or address the phone can actually reach. Set `database` to the desktop's existing sync database when the disposable test passes.

Start with `systemctl --user enable --now remote-codex-android`. Enable systemd linger for the server account if schedules must run during logout.

On the phone, enter the host, port, and SSH username. To use an existing key for that account, tap **Import SSH private key** to choose a file or **Paste SSH private key** to paste its text. Enter its passphrase if it is encrypted. The app saves the encrypted credentials after SSH authentication succeeds. It runs `remote-codex-android` if that launcher is on the server's PATH. Otherwise it uses `node` from the PATH and the default companion paths above.

To use a phone-generated key, tap **Copy public key** and add it to the account's `authorized_keys` using a separate entry. Set the command and paths for that account:

```text
restrict,command="/usr/local/bin/node /home/user/.local/share/remote-codex-android/app/android/companion/relay.cjs /run/user/1000/remote-codex-android/control.sock" ssh-rsa PHONE_PUBLIC_KEY
```

On the first connection, the app displays the server's SSH fingerprint. Confirm it to connect. The app remembers it and prompts again if the server's SSH identity changes. The companion listens on a private Unix socket. A phone-generated key can be revoked by removing its `authorized_keys` entry.

## Server schedule delivery

Update all desktops using the shared profile to a build with server schedule ownership support before enabling `dispatchSchedules`. Back up the existing sync database, then set the flag to `true` and restart the service. The registration grants delivery to the server worker for that exact profile while the Android and desktop schedules still use the same database. The worker uses the existing delivery leases and confirmation records. Keep the companion's `runner.json` with the service configuration so restarts recover the same worker identity.

To test, schedule a disposable prompt from Android, close both clients, and reopen the conversation after the due time. Verify one turn and one sent receipt. Also confirm the desktop sees pins and shortcut edits made from the phone. Run `node --test test/android-companion.test.cjs` for isolated protocol and delivery checks.

To return delivery to the desktop, let the worker finish its active delivery receipts, set `dispatchSchedules` to `false`, and restart the companion once. It releases its registration for that profile.

If `runner.json` is missing, stop the companion service and restore its ownership from the existing sync database. Use the same config and socket paths as the service.

```sh
systemctl --user stop remote-codex-android
node android/companion/server.cjs --recover-runner "$HOME/.config/remote-codex-android/config.json" "$XDG_RUNTIME_DIR/remote-codex-android/control.sock"
systemctl --user start remote-codex-android
```

Recovery leaves delivery records in SQLite. Review any unconfirmed or interrupted deliveries with **Check delivery** before retrying.
