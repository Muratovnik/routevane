<p align="center">
  <img src="web/public/routevane-logo.svg" alt="" width="72">
</p>
<h1 align="center">Routevane</h1>
<p align="center">Routing lists for your router or VPN client, built on your computer.</p>
<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>
<p align="center">
  <a href="https://github.com/Muratovnik/routevane/releases/latest"><img src="https://img.shields.io/github/v/release/Muratovnik/routevane?label=release&style=flat-square" alt="Latest release"></a>
  <a href="https://github.com/Muratovnik/routevane/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Muratovnik/routevane/ci.yml?branch=main&label=checks&style=flat-square" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Muratovnik/routevane?style=flat-square" alt="MIT license"></a>
</p>

<p align="center"><a href="#download-and-start">Install</a> · <a href="#build-your-first-profile">Build a profile</a> · <a href="docs/README.md">Documentation</a></p>

If you already route selected services through a VPN on your router, Routevane
gives you a list of destinations to import and refresh. For example, on a
Keenetic running KeeneticOS 5.0 or later, start with the supplied YouTube list
and export a DNS route group for your existing routing setup.

Combine built-in or custom lists in a profile, export it for more than one
device, and refresh the lists on demand or on a schedule. If a scheduled
build fails, the last valid file stays available. Routevane runs locally
without an account. In this example, the router applies the exported rules
to your existing VPN connection.

![The Lists screen with sample routing lists and categories](docs/images/lists.png)

## Download and start

Get the installer or ZIP under **Assets** on the
[latest release page](https://github.com/Muratovnik/routevane/releases/latest).
Use the accompanying `SHA256SUMS` to [verify your download](docs/installation.md#verify-a-download).
The packages include everything needed to run Routevane.

### Desktop application (Windows)

On Windows x64, run `Routevane-X.Y.Z-x64-setup.exe`. The app opens in its own
window and installs for the current user without administrator rights. Windows
may show a SmartScreen warning because the installer is unsigned.
[Desktop installation and updates](docs/installation.md#desktop-application-windows).

### CLI package (Windows, Linux, macOS)

Extract the complete ZIP for your platform. Packages are available for Windows
and Linux (x64 and ARM64) and macOS 13 or later (Apple silicon).
On Windows, double-click `start-routevane.cmd`. On Linux or macOS, run
`sh ./start-routevane.sh` from the extracted folder. If the browser does not open,
go to **http://127.0.0.1:8765**. Keep the terminal open while you work.
[CLI launch options and backups](docs/installation.md#cli-package-windows-linux-macos).

## Build your first profile

1. Open **Profiles → Build a profile**. Name the profile **YouTube** and select
   the **YouTube** list.
2. In **Format**, choose **DNS routes (FQDN groups)**, then click
   **Create and prepare**.
3. Download the prepared `.txt` file from the profile page. You can inspect
   it without a router. See the [device delivery guide](docs/usage.md#applying-an-artifact-to-a-device)
   for the next step.

Subscription links work only on the computer running Routevane. If you use one,
save it when it appears because its secret is shown only once. To send rules to
a device automatically, enable delivery separately in **Connections**.

## Supported outputs

Keenetic IPv4 routes and FQDN groups, sing-box, OpenWrt, MikroTik, and AmneziaVPN.
Check the [format guide](docs/usage.md#supported-outputs) for import methods and
what has been verified on each platform.

## Status

Keenetic delivery has protocol tests. Physical-router operation, OpenWrt firewall
integration, MikroTik execution, AmneziaVPN import, and live sing-box reload
remain unverified. [Open work and limits](docs/requirements.md#open-work-and-limits)
· [Changelog](CHANGELOG.md)

## Documentation

[Installation, updates, and backups](docs/installation.md) ·
[CLI, custom lists, and device delivery](docs/usage.md) ·
[Plugins](examples/plugins/README.md) and [SDK](sdk/routevaneplugin/README.md) ·
[Contributing](CONTRIBUTING.md) · [All docs](docs/README.md) ·
[Документация на русском](docs/ru/README.md)

## Help

Report problems in [GitHub Issues](https://github.com/Muratovnik/routevane/issues).
Include your Routevane version, operating system, package type, and exact error.
Keep subscription links, passwords, and databases private.
Report vulnerabilities through the [security policy](SECURITY.md).

## License

[MIT](LICENSE)
