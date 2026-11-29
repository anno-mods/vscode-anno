# Detailed Setup

## Configure Path

Go into `File` > `Preferences` > `Settings` and search for `anno` to configure the following:

### Anno 117

- `Anno.117: Game Path`: Path to your Anno installation.

  This can be your normal game installation, with `Bin/Win64/Anno117.exe` and `maindata/config.rda`.

  A copied archive root is also supported: keep `maindata/config.rda` and any `maindata/zz_patchfiles_*.rda` under the configured folder. An executable is not required for an explicitly selected archive root. New or changed patch archives are detected automatically.

  E.g. *'C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 117'*.

  Alternatively, it can be where you extracted all RDA files using the [RDAExplorer](https://github.com/lysannschlegel/RDAExplorer).

  E.g. *`c:\anno\all-rda`* if you have
  *`c:\anno\all-rda\data\base\config\export\assets.xml`* in that location.

  Keep extracted snapshots separate from archive roots. A folder containing extracted `data/base/config/export/assets.xml` uses the extracted data rather than the RDAs.

- `Anno.117: Mods Folder`: Path to your `mods/` folder to deploy and resolve dependencies.

  Defaults to *'&lt;Game Path&gt;/mods/'*.

### Anno 1800

- `Anno: Rda Folder`: Path to your Anno installation.

  This can be your normal game installation, with `maindata/data*.rda`.

  E.g. *'C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 1800'*.

  Alternatively, it can be where you extracted all RDA files using the [RDAExplorer](https://github.com/lysannschlegel/RDAExplorer).

  E.g. *`c:\anno\all-rda`* if you have
  *`c:\anno\all-rda\data\config\export\main\asset\assets.xml`* in that location.

  You can also use a folder of selected `.rda` files. Each file is read from the highest-numbered archive containing it.

- `Anno: Mods Folder`: Path to your `mods/` folder to deploy and resolve dependencies.

## Syntax Check and Auto Complete

The below features are set up for you by default, unless you change their settings.

You can change a setting by going to `File` > `Preferences` > `Settings` and then search for the settings key.

### Modinfo.json Schema

The modinfo.json schema enables auto complete and syntax check.

It is automatically added your workspace settings file `.vscode/settings.json`, unless you deactivate it under `anno.workspaceSchemas`.

By default, it has the following content:

```json
"json.schemas": [
  {
    "fileMatch": [
      "/modinfo.json"
    ],
    "url": "https://raw.githubusercontent.com/anno-mods/vscode-anno/main/languages/modinfo-schema.json"
  }
]
```

### XML Completion and Validation

Both games use **Anno ModOps XML** for template-aware completion and validation. No XSD or Red Hat extension is required.

Workspace setup assigns this mode to configuration XML under both game path layouts and to `*.include.xml`. Disable automatic language assignments with `anno.workspaceCustomXmlLanguage`. Existing user language overrides are preserved.

Legacy extension-owned XML schema associations are removed automatically. The JSON schema for `modinfo.json` remains independent.

Configure the game path so the extension can read templates, property definitions and datasets. Parsed metadata is cached in extension storage. On startup and use, source signatures detect changed archives, including newly added Anno 117 patch RDAs, and rebuild only stale caches.

To investigate slow initial performance labels, open **Output → Anno Modding Tools** after reloading VS Code with a patch file active. The `[startup]` lines report synchronous activation phases, background database loading (including disk cache hits), the wait before the first live validation, target resolution/extraction, native validation, and submission of performance labels. Activation timing starts when the extension's `activate` function is entered; it excludes VS Code startup and module loading. Database work runs separately and its duration should not be added to the live-validation duration. Compare a first launch with a subsequent reload to distinguish rebuilding game-data caches from repeated work.

Workspace manifests and mod symbol files are discovered asynchronously; `[scan]` lines report their durations and directory/file counts. Broad workspace discovery skips version-control directories, `node_modules`, build/output directories (`build`, `out`, `dist`, `release`), temporary directories (`tmp`, `temp`), and tool caches such as `.rda-extraction` and `.modcache`. An explicitly selected mod root can still live in one of those directories. Individual mod XML files are parsed between event-loop yields; a particularly large patch can still take time to parse.

Auto-include discovery skips those directories and configured extracted game-data folders. Other closed XML files are streamed in small chunks first; only possible marker matches are read in full. Open documents remain eligible, including unsaved auto-include blocks.

See [Auto Complete](editing/auto-complete.md) and [Syntax and Error Checking](editing/analysis.md) for supported contexts and validation behavior.

## Recommended Plugins

### glTF Tools

There's a plugin that can preview glTF models which can be useful if you work with the glTF based Blender import/export tools.

[glTF Tools](https://marketplace.visualstudio.com/items?itemName=cesium.gltf-vscode)
