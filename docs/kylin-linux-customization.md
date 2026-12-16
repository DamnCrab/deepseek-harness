# Kylin Linux Desktop customization

This fork is based on `dsh-v0.3.0-rc.2` (`3c8592f5417a5cb74e52832ac656260f3a3b58ee`) and adds the following Linux desktop changes for 银河麒麟 V10 SP1 (UKUI / X11):

- Windows-style 40 DIP top bar on Linux (title bar overlay, menu overlay and drag regions).
- System tray + first-close background notice; if no tray exists, closing the window now quits through the normal quit flow instead of hiding an unreachable window.
- `Manage dsh Command…` on Linux, using `DSH_DESKTOP_CLI=1` to run the bundled CLI through the AppImage and installing `~/.local/bin/dsh`.
- IME environment fallback: launch the AppImage with `GTK_IM_MODULE=fcitx`, `QT_IM_MODULE=fcitx`, `XMODIFIERS=@im=fcitx` when absent (see `run-dsh-desktop.sh` in the local test setup).
- Profile recovery: healthy-start snapshots (`profile-recovery.ts`), `--safe-mode` with a temporary `DSH_HOME`, rollback menu entries, and an AppImage-aware detached relaunch helper.
- Linux directory picker uses the existing upstream `directory-picker-auto` browse fallback; no patch is required.

## Official Computer Use on Linux

`apps/desktop-host` now depends on the experimental official provider
`@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` and its registry
`@deepseek-ai/dsh-computer-use`. The desktop-host bundle patch mounts them only on
Linux under the isolated `computerUse: computer-use-next` realm, matching the
approach used by the community DSH NEXT shell. The provider is the same one used
by DSH NEXT and exposes the Cua Driver native tools (`cua_driver_native__*`).

On Kylin V10 SP1 X11 the community plugin `dsh-cua-linux` (installed separately in
the `desktop` profile) was faster and cheaper for simple clicks: its XTEST click
worked on the first attempt, while the official provider's background
(XSendEvent) click did not move the Electron page and needed
`delivery_mode: foreground`. The official provider has many more tools
(59 vs 20) and richer state/verification helpers. Both can coexist.

## GitHub Actions

`.github/workflows/kylin-linux-appimage.yml` builds the unsigned Linux x64
AppImage on a GitHub-hosted Ubuntu 22.04 runner with a placeholder test/nightly
packaging preset (no live update endpoints) and uploads the AppImage,
`linux-x64-release.json`, `nightly-linux.yml` and `SHA256SUMS.txt` as an
artifact. Trigger it by pushing the `kylin-linux` branch or by manual
`workflow_dispatch`.

The native `@trycua/cua-driver` platform package is unpacked beside `app.asar`; `apps/desktop-host/src/cua-driver-resolution.ts` installs a Node resolution hook that redirects only that platform package to `app.asar.unpacked`. Without this hook `dlopen` fails with ENOTDIR on a path inside the archive.

## Linux window icon and desktop identity

`apps/desktop/package.json` sets `desktopName: "deepseek-harness.desktop"` and the electron-builder Linux config enables `syncDesktopName`. This makes the running window WM_CLASS and the AppImage `.desktop` file StartupWMClass both `deepseek-harness`. Linux `BrowserWindow`s also receive `icon: resources/icon.png` (main window option plus a `browser-window-created` fallback for welcome/auxiliary windows), so the dock/taskbar uses the DeepSeek Harness whale icon instead of the theme generic gear.
