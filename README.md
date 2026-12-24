# Nik's Copy Environment

[![Foundry VTT](https://img.shields.io/badge/Foundry%20VTT-V14-orange.svg)](https://foundryvtt.com)
[![Systems](https://img.shields.io/badge/Systems-Any-blue.svg)](https://foundryvtt.com/packages/systems)
[![Latest Release](https://img.shields.io/github/v/release/nschoenwald/niks-copy-environment?color=purple)](https://github.com/nschoenwald/niks-copy-environment/releases/latest)
[![Latest Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-copy-environment/latest/module.zip?label=latest%20downloads)](https://github.com/nschoenwald/niks-copy-environment/releases/latest)
[![Total Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-copy-environment/module.zip?label=total%20downloads)](https://github.com/nschoenwald/niks-copy-environment/releases)

Copy your Foundry setup (core, system and module versions) in one click, and move world, user and player settings between worlds with a preview of every change. Works with **any game system** in **Foundry VTT v14**, and is tuned for **D&D 5e 6.x**.

![](https://i.gyazo.com/8f41b4e7f52e8f560f9265774a9849db.gif)

---

## ✨ Features

- **Where to find it**: Open the **Settings** tab in the sidebar and **right-click** the information below the "General Information" header.
- **Copy as text**: Copies your core version, system and all active modules (with versions and authors) to the clipboard. Handy for bug reports.
- **Copy as JSON**: Downloads the same summary as a JSON file, including each package's manifest link.
- **Export Settings**:
  - Pick exactly which settings and players to export, with search and filters.
  - Settings are grouped by module and marked **Active**, **Inactive** or **Orphaned** (left behind by an uninstalled module).
  - Settings still at their default value are marked, so you can see what you actually changed.
  - Quick buttons: **Select All**, **Active Only** and **Deselect All**. They only affect the entries that your search and filters currently show.
  - Optionally includes your compendium folders, so they can be rebuilt in the new world.
  - Settings that look like passwords or API keys are marked **Private?** and unticked.
- **Import Settings**:
  - Shows the new and current value of every setting side by side, with a **Changed** filter.
  - Modules are marked **Active**, **Inactive** or **Not Installed**, with a warning before you import settings for modules that aren't installed.
  - Choose individual world, user and client settings, and individual player changes (color, role, avatar, permissions and flags).
  - Match players whose names differ between the worlds, for example "Nik" to "GM Nik".
  - Modules and compendiums that only exist in the target world keep their settings, unless you choose to replace the lists completely.
  - Shows a summary of all changes before anything is saved, and offers to download a **backup** of the current values first.
  - Everything stored on the server is checked first. If something is rejected, nothing is changed.
  - If you change the default selection, your choice is remembered for the next import.
  - Warns you if you skip the module list, so modules don't end up disabled by accident.
  - Older export files from Forien's Copy Environment still work.

---

## ⚙️ For GMs

- **Who can import what**:
  - **World** settings and changes to **other players** can only be imported by a GM. Entries you aren't allowed to change are locked.
  - **User** settings are applied to the user doing the import.
  - **Client** settings are saved in the importing browser.
- **Roles and permissions**: Changes to a player's role and permissions are unticked by default. Your own role is never imported, so you can't lock yourself out.
- **Undo an import**: Import the backup file that was downloaded before. It contains the previous values of everything the import changed. Settings, player data and compendium folders that the import newly added stay in the world.
- **Files from older versions**: They still work, but don't say where the settings of inactive modules are stored. Those are marked **Unknown type** and unticked. Enable the modules first and import the file again, or create a new export.
- **Merge or replace**: The list of enabled modules and the compendium configuration (folders, locks and permissions) are merged by default. Untick **Keep modules and compendiums that only exist here** to make them match the file exactly. For backups, this is unticked by default, so the old lists are restored exactly.
- **Matching players**: Players are matched by name. Use **Import to** to pick another user or to skip a player. Each user can only be picked once.
- **Private data**: An export contains the values of all selected settings. Settings are only recognized as private by their names (such as "API key" or "password"), so check the list yourself before you share a file. Private data inside a player's module data is marked, but the player stays ticked.
- **Safe defaults**: World time, the pf2e world creation date and the D&D 5e migration version and first-run flag are unticked by default, so importing doesn't disrupt the target world.
- **Number of characters**: Limits how much of each value the import preview shows (default 500, 0 for no limit). Very long values are only shortened in the preview and are always imported in full.
- **Reload**: After an import, Foundry reloads automatically after a few seconds. If world settings or other players were changed, all connected players reload as well.

---

## 🧑‍💻 For Module Developers

- **Opt out**: Add this to your module's `module.json` to keep your settings out of exports. Settings from older files are locked in the import dialog. Whether your module is enabled is still copied, but its settings aren't.
  ```json
  "flags": {
    "noCopyEnvironmentSettings": true
  }
  ```
- **API**: Available on `globalThis.NiksCopyEnvironment` after `init`:
  - `NiksCopyEnvironment.openExport()` opens the export dialog.
  - `NiksCopyEnvironment.openImport()` asks for an export file and opens the import dialog.
  - `NiksCopyEnvironment.Core.copyAsText()` and `Core.saveSummaryAsJSON()` copy or download the environment summary.
- **Export file format** (version 3): `settings` is a list of `{ key, scope, value }`, where `scope` is `world`, `user` or `client` and `value` is a JSON string. `purpose` is `export` or `backup`.
- **Tests**: `node --test 'tests/*.test.mjs'` runs the import and export logic. It needs a Foundry V14 installation next to the repository, or its path in `FOUNDRY_PATH`.

---

## 🌐 Languages

🇬🇧 English · 🇩🇪 Deutsch (thanks brockhaus) · 🇫🇷 Français (thanks rectulo, reviewed by Kameleau) · 🇮🇹 Italiano (thanks [@GregoryWarn](https://github.com/GregoryWarn)) · 🇧🇷 Português (Brasil) (thanks vithort) · 🇯🇵 日本語 (thanks touge) · 🇵🇱 Polski (thanks Lioheart)

The parts of the translations (except French) added since the module was renamed were written with AI help and may contain mistakes. Corrections are welcome as an issue or pull request.

---

## 📦 Installation

This module isn't in Foundry's package browser. To install it, open **Add-on Modules** on Foundry's setup screen, click **Install Module**, paste this URL into **Manifest URL** and click **Install**:

```
https://github.com/nschoenwald/niks-copy-environment/releases/latest/download/module.json
```

Requires **Foundry VTT 14.371** or newer (v14). Works with any game system.

---

## Modules by Nik

All modules by Nik, with what they do: **[nschoenwald.github.io](https://nschoenwald.github.io/)**

---

## 🙏 Credits

Based on [Forien's Copy Environment](https://github.com/League-of-Foundry-Developers/foundryvtt-forien-copy-environment) by **Forien** and **Blair McMillan**, maintained by the [League of Foundry Developers](https://discord.gg/gzemMfHURH). Not affiliated with Foundry Gaming LLC.
