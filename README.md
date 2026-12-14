<h1 align="center">BIOS Workbench</h1>

<p align="center"><strong>Browse your BIOS. Compare profiles. Plan your next changes.</strong></p>
<p align="center">ASRock X870E Nova WiFi · Windows x64 · Local BIOS planning</p>

<p align="center">
  <a href="https://github.com/DarkK3y-v2/bios-workbench/releases/download/v0.2.0-dev/BIOS-Workbench-v0.2.0-dev-windows-x64.exe"><strong>Download for Windows</strong></a>
  · <a href="https://github.com/DarkK3y-v2/bios-workbench/releases/tag/v0.2.0-dev">Release notes and SHA-256</a>
  · <a href="docs/guide-de.md">Deutsche Anleitung</a>
</p>

![Basic mode showing Fast Boot in the Boot menu with profile, default and planned values alongside setting help](docs/images/boot.jpg)

Explore familiar BIOS tabs and review settings side by side before entering setup. The Workbench reconstructs menus from firmware and cross-checks them against recorded BIOS screens. BIOS **4.70** has the most complete menu reference.

[Get started](#get-started) · [What you can do](#what-you-can-do) · [Build from source](#build-and-run) · [Known limits](#known-limits)

## What you can do

| Workflow | In the Workbench |
| --- | --- |
| **Browse in Basic** | Find settings in familiar BIOS menus and compare your saved configuration, firmware defaults and planned values. |
| **Organize your plans** | Keep named plans and reference profiles, compare or merge selected changes, and restore earlier snapshots. |
| **Apply changes manually** | Take an offline HTML checklist into setup, then check your changes against a fresh BIOS export. |
| **Inspect in Expert** | Compare firmware versions and examine menu conditions, source evidence and unresolved parts of the reconstruction. |

## Get started

1. Download the [Windows x64 development preview](https://github.com/DarkK3y-v2/bios-workbench/releases/tag/v0.2.0-dev). Put the EXE in a writable folder and create an empty `Originals` folder next to it. Windows needs the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
2. Launch the app and open **Settings → BIOS version**. Import an [unmodified BIOS ZIP for the X870E Nova WiFi](https://pg.asrock.com/mb/amd/X870E%20Nova%20WiFi/bios.html). The app copies it into the local database for analysis.
3. If you have a supported A25 profile, import it under **BIOS profile**, select it as **Configured**, and use **Main → Create plan from profile** to start with its values.
4. Select an editable setting and press **F2** to change its Custom value. Use **Ctrl+Z** to undo and **Ctrl+Enter** to review. Save a Workbench plan as JSON or export an offline HTML checklist.

The Workbench never flashes firmware or writes to NVRAM.

## Read the table

| Column | Where the value comes from |
| --- | --- |
| **Configured** | The saved BIOS profile selected as your reference. |
| **Default** | The static default declared in the firmware setup data. |
| **Custom** | Your plan, including values inherited from its own base profile. |

The **Configured** picker remembers your reference for each firmware archive. Choose **No profile** to clear it. Changing the reference leaves your plan and its base intact. A dash means the value is unavailable. Windows can identify the board and BIOS version, but cannot provide a reliable live reading for every setting. **Auto** leaves the decision to firmware.

The setting inspector puts the Custom value and plan action first. For settings with Workbench guidance, **Overview**, **Advice** and **Sources** keep the explanation, checks and evidence within easy reach. Named AMD reference links open in your default browser.

BIOS 4.70 includes additional English explanations for selected menus, actions and fan-curve fields. These identify their firmware or historical image basis. The original help is shown separately where available. Hardware-specific advice depends on the available evidence.

**Historical BIOS help** shows the captured help separately from firmware definitions and Workbench guidance. A reference transcription can be checked against its original image. **Copy setting report** prepares a report for the selected setting. It includes Configured, Default and Custom only when you opt in.

Use the previous and next view buttons or **Alt+Left / Right** to return after a jump. The history restores the selected row, search, filters and scroll positions, including supported plan review and dependency dialogs. It survives profile refreshes and resets when the firmware archives change.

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

The x64 MSVC build includes the C runtime. To run the resulting EXE or restore a portable backup, the destination PC needs WebView2 Runtime.

The public checkout includes the embedded menu data and icon resources needed to build. To run an offline smoke check without firmware or profiles, use:

```powershell
cargo test --release --locked --offline --target-dir target/v0.2 update::tests::rejects_wrong_checksums_and_incomplete_catalog
node --test src/workbench.test.js
```

The second command requires Node.js and has no package dependencies. The full Rust suite additionally uses the project’s local reference firmware, exports and screenshots. Two separate ASRock network tests run only when explicitly selected.

## Tailor the guidance to your system

**Main** and **Settings → My system and my goal** show the processor, graphics adapters, and memory detected on the current Windows PC. Expand **Hardware details · Windows** for the reported motherboard, BIOS, processor topology and caches, memory devices and speed, and graphics memory and drivers. This is a local inventory taken at startup. Live utilization, clocks and temperatures are outside the inventory. Goal and cooling preferences are saved separately.

Choose **CPU cooling** to tailor the checks in Recommendations. The cooler model and notes are optional. **Main radiator size** appears for AIOs and custom liquid loops. Existing cooling notes remain in **Cooling notes**. These preferences change the suggested measurements. Firmware values and plans remain unchanged.

On the X870E Nova WiFi, **M2_5 occupancy** is an optional manual entry. Main shows the board-specific PCIE3 conflict when you mark that slot as occupied.

## Compare profiles and keep a history

![Profiles view comparing three LED values across two saved profiles](docs/images/profiles.jpg)

Navigate differences by BIOS menu. Merge selected changes into a copy, save a stability note with a snapshot, or restore an earlier plan as a separate copy.

In **Manage plans**, expand the change count below a plan to see its BIOS paths and values from base to Custom. Select a row to open the setting in the active plan.

After applying changes manually, use **Review plan → Verify against export**. Import or select a same-version BIOS export to see which explicit changes match, differ, or cannot be verified. The file's date and origin matter. Image-only targets have no profile value to compare.

**Save check to history** keeps the check time, source filename, checksum, totals and the exact plan snapshot. Review plan indicates when the saved check covers different plan values or a different base. Builds released before this feature may be unable to read a local plan file with saved checks.

**Main → Last export check** shows the recorded export and whether the active plan has changed. **Review plan → Find unresolved causes** groups open rules by the input they need, with links to the affected BIOS settings.

**Firmware coverage** on Main and under Sources lists the reconstructed forms, historical image checks, inferred paths and unresolved rows by BIOS tab.

With a goal other than **Balanced**, the Recommendations list brings related settings to the top. All entries remain available, and search continues to prioritize the query.

## Check what changed between firmware versions

![Expert mode comparing CSM conditions and form IDs in BIOS 4.20 and 4.70](docs/images/versions.jpg)

Here, **CSM** is marked as changed even though both versions declare **Disabled** as the default. The conditions and form ID changed. Open either version to inspect it before migrating a plan.

## Known limits

- **Board and version coverage.** Firmware analysis has been checked against 3.25, 4.20, 4.60 and 4.70. A25 decoding is experimental and limited to supported layouts for 3.25 and 4.70. Review ambiguous migration matches manually.
- **Menu visibility.** A firmware entry may be hidden on your hardware. Runtime callbacks, dynamic labels and menus such as ECO Mode remain partially reconstructed.
- **Recommendations.** Under **Main → Recommendations**, explanations and trade-offs are editorial guidance. Hardware-specific guidance targets the X870E Nova WiFi with BIOS 4.70 and a Ryzen 9 9950X3D. Stability depends on your system.
- **Update checks.** A manual or optional startup check contacts ASRock. If the live catalog is unavailable, Main shows the last confirmed release date and offers a link to the board’s official BIOS page in your default browser. Sources identifies local archives whose manufacturer checksum has not been confirmed. To verify a matching local copy, enable the ASRock catalog and import the ZIP again.
- **Native export.** Expert mode supports a narrow experiment with two specific 4.70 templates and three LED fields. **Do not load experimental A25 exports into your BIOS.** Hardware compatibility remains unverified.

## Local data and privacy

Keep `Database/` private. Portable backups can include unencrypted profiles, firmware, screenshots, settings and personal notes. Redact identifying details in issue reports and keep raw profiles and backups out of public attachments.

[Development status](PROJECT.md) · [Research notes](RESEARCH.md) · [Project rules](AGENTS.md)
