# BIOS Workbench

**Plan BIOS changes in Windows, compare saved profiles, and take a checklist back to setup.**

Built for the **ASRock X870E Nova WiFi** · Windows x64 · 0.2.0-dev

[Build and run](#build-and-run) · [First session](#first-session) · [Known limits](#known-limits) · [Deutsche Anleitung](docs/guide-de.md)

![Basic mode showing Fast Boot in the Boot menu with profile, default and planned values alongside setting help](docs/images/boot.jpg)

BIOS Workbench reconstructs setup menus from firmware and cross-checks them against recorded BIOS screens. Browse the familiar tabs in **Basic**, or switch to **Expert** to inspect the evidence behind a setting. The app never flashes firmware or writes to NVRAM.

## Read the table

| Column | Where the value comes from |
| --- | --- |
| **Configured** | The saved BIOS profile selected as your reference. |
| **Default** | The static default declared in the firmware setup data. |
| **Custom** | Your plan, including values inherited from its own base profile. |

Changing the reference leaves your plan intact. A dash means the value is unavailable. Windows can identify the board and BIOS version, but cannot provide a reliable live reading for every setting. **Auto** leaves the decision to firmware.

## Build and run

Use Windows x64 with [Git](https://git-scm.com/download/win), [stable Rust](https://rustup.rs/) (MSVC), Visual Studio 2022 Build Tools with **Desktop development with C++** and a Windows SDK, and the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

Run these commands in PowerShell from a writable directory. The first build needs internet access to fetch dependencies.

```powershell
git clone https://github.com/DarkK3y-v2/bios-workbench.git
cd bios-workbench
New-Item -ItemType Directory -Force -Path .\Originals | Out-Null
cargo build --release --locked --target-dir target/v0.2
.\target\v0.2\release\bios-workbench.exe
```

The empty `Originals` folder helps the app locate the project root. The repository includes a historical menu index. Supply your own firmware archive and optional profile to populate the views below.

## First session

1. Download an unmodified BIOS ZIP for the [X870E Nova WiFi from ASRock](https://pg.asrock.com/mb/amd/X870E%20Nova%20WiFi/bios.html). Version **4.70** has the most complete menu reference.
2. On first launch, open the gear at the bottom left. Choose **Settings → BIOS version** and import the ZIP. This adds a local copy for analysis.
3. If you have a matching A25 file, import it under **BIOS profile** and select it as **Configured**.
4. Choose **Main → Create plan from profile**. Select an editable setting and press **F2** to change its Custom value. Use **Ctrl+Z** to undo.
5. Press **Ctrl+Enter** to review your plan. Export an offline HTML checklist for use at the machine or save a Workbench plan as JSON.

### Compare profiles and keep a history

![Profiles view comparing three LED values across two saved profiles](docs/images/profiles.jpg)

Navigate differences by BIOS menu. Merge selected changes into a copy, save a stability note with a snapshot, or restore an earlier plan as a separate copy.

### Check what changed between firmware versions

![Expert mode comparing CSM conditions and form IDs in BIOS 4.20 and 4.70](docs/images/versions.jpg)

Here, **CSM** is marked as changed even though both versions declare **Disabled** as the default. The conditions and form ID changed. Open either version to inspect it before migrating a plan.

## Known limits

- **Board and version coverage.** Firmware analysis has been checked against 3.25, 4.20, 4.60 and 4.70. A25 decoding is experimental and limited to supported layouts for 3.25 and 4.70. Review ambiguous migration matches manually.
- **Menu visibility.** A firmware entry may be hidden on your hardware. Runtime callbacks, dynamic labels and menus such as ECO Mode remain partially reconstructed.
- **Recommendations.** Under **Main → Recommendations**, explanations and trade-offs are editorial guidance. Hardware-specific guidance targets the X870E Nova WiFi with BIOS 4.70 and a Ryzen 9 9950X3D. Stability depends on your system.
- **Update checks.** A manual or optional startup check contacts ASRock. If the live catalog is unavailable, the dated fallback cannot confirm that your firmware is current.
- **Native export.** Expert mode supports a narrow experiment with two specific 4.70 templates and three LED fields. **Do not load experimental A25 exports into your BIOS.** Hardware compatibility remains unverified.

## Local data and privacy

Keep `Database/` private. Portable backups can include unencrypted profiles, firmware, screenshots, settings and personal notes. Redact identifying details in issue reports and keep raw profiles and backups out of public attachments.

[Development status](PROJECT.md) · [Research notes](RESEARCH.md) · [Project rules](AGENTS.md)
