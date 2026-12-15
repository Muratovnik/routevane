<p align="center">
  <img src="docs/images/routevane-icon.png" alt="" width="72" height="72">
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

Want to send only YouTube traffic through a VPN? For KeeneticOS 5.0 or later,
Routevane builds a DNS route group from the supplied YouTube list. Your router
must already have a VPN configured.

Add your own lists, export a profile in several formats, and schedule updates.
If a scheduled build fails, the last valid file stays available. Routevane
runs on your computer without an account.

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
[CLI launch options and backups](docs/installation.md#cli-package-windows-linux-macos) · [CLI basics](docs/usage.md#cli-basics)

## Build your first profile

1. Open **Profiles → Build a profile**. Name the profile **YouTube** and select
   the **YouTube** list.
2. In **Format**, choose **DNS routes (FQDN groups)**, then click
   **Create and prepare**.
3. Download the prepared `.txt` file from the profile page. You can inspect
   the domain groups without a router.

To route these domains through your VPN on KeeneticOS 5.0 or later, choose one method.

- **From Routevane.** In **Connections**, save the router address, login and
  VPN interface ID (for example, `Wireguard0`). Open **Send** for the DNS format
  and select that connection. [Compare with router](docs/usage.md#comparing-a-keenetic-router-before-taking-over-a-manual-rule)
  shows how coverage of existing manual groups would change. Choose **Preview
  changes** and review the proposed changes before clicking **Apply**.
- **Manually.** Import the commands from the file in the KeeneticOS command
  line. The file defines groups only. On the router, assign each group to the
  VPN interface. Routevane cannot take over a manually created group by name.

For your own destinations, open **Lists → New list**. Combine pasted entries,
text files and public HTTPS file links. Choose **Check sources**, review the
results and save the list. On its card, choose
[Create a profile with this list](docs/usage.md#creating-a-custom-list-from-text-files-and-links).

Subscription links work only on the computer running Routevane. Save the link
when it appears because its secret is shown only once.

## Supported outputs

| Format | How to use it | Still unverified |
| --- | --- | --- |
| Keenetic DNS (FQDN groups) | CLI import or delivery as above | Physical router (protocol tested) |
| Keenetic IPv4 routes | Import a BAT file or send from Routevane | Physical router (protocol tested) |
| sing-box | Use a JSON rule set or deliver to a local file | Live reload |
| OpenWrt | Install the dnsmasq nftset snippet manually | Firewall integration |
| MikroTik | Import the address list script manually | Device execution and recovery after interruption |
| AmneziaVPN | Import the split-tunnel JSON list | Client import |

[Format guide](docs/usage.md#supported-outputs)

## Scheduled delivery

If the router requires a password, only Windows can save it for automatic
delivery. On Linux and macOS, send manually and enter the password each time.
[Local sing-box delivery](docs/usage.md#applying-a-rule-set-to-a-local-sing-box)
needs no password on any of the three platforms.

In **Connections**, save the password if required and enable automatic delivery.
On the profile's **Publishing** tab, select the connection for the format and set
daily or weekly refresh. Keep Routevane running. Each run sends only the
files it successfully publishes.

## Status

[Open work and limits](docs/requirements.md#open-work-and-limits) · [Changelog](CHANGELOG.md)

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
