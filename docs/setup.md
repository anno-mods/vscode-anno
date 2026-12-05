# Setup

## Game Paths

Open Settings and search for `anno`. Each game has its own settings:

| Game | Game Path | Mods Folder |
| --- | --- | --- |
| Anno 117 | `anno.117.gamePath` | `anno.117.modsFolder` |
| Anno 1800 | `anno.1800.gamePath` | `anno.1800.modsFolder` |
| Anno 2070 | `anno.2070.gamePath` | `anno.2070.modsFolder` |

**Game Path** can point to your game installation, an RDA archive folder, or extracted game data.

- **Anno 117:** an installation or archive root contains `maindata/config.rda` and any `maindata/zz_patchfiles_*.rda` files.
- **Anno 1800:** use the installation containing `maindata/data*.rda`, or a folder of selected `.rda` files.
- **Anno 2070:** use the installation or an archive folder containing `Data1.rda`, the latest configuration patch (`patch8.rda`), expansion archives, and English language archives.

For example: `C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 1800`.

For extracted data, select the folder containing `data/`, with assets at:

| Game | Assets path |
| --- | --- |
| Anno 117 | `data/base/config/export/assets.xml` |
| Anno 1800 | `data/config/export/main/asset/assets.xml` |
| Anno 2070 | `data/config/game/assets.xml` |

Keep extracted data separate from archives: when both are present, extracted data takes precedence.

**Mods Folder** is used for deployment and dependency lookup.
Anno 117 defaults to `<Game Path>/mods/` for installations and archive roots.
Set it explicitly for Anno 1800, Anno 2070, or extracted data.

For Anno 2070, set `"Anno": 5` in `modinfo.json`. GUID and template suggestions use the 2070 exports; diffs and live ModOp analysis use the native 2070 adapter with the same ModOp syntax as Anno 117. Deploy copies the mod files to the configured folder; it does not create or install 2070 RDA replacements.

## Legacy Settings

On activation, the extension migrates `anno.rdaFolder`, `anno.modsFolder` and
`anno.autoGuid` to `anno.1800.gamePath`, `anno.1800.modsFolder` and
`anno.1800.autoGuid` at the same user, workspace or folder scope.
Explicit new values are preserved. Old keys are removed only after the new value
is saved, and remain fallbacks if settings cannot be written.
Within each scope, the new key takes precedence; normal folder/workspace/user
precedence still applies.

## Completion and Validation

Opening a mod workspace configures these features automatically:

- JSON completion and validation for `modinfo.json` and `modinfo.jsonc`.
- **Anno ModOps XML** mode for the supported games' configuration paths and `*.include.xml` files.

The game path is required for template and GUID suggestions. Red Hat XML and XSD files are not required.

To disable automatic workspace configuration, use `anno.workspaceSchemas` for JSON schemas and `anno.workspaceCustomXmlLanguage` for XML language assignments. Existing language overrides are preserved.

See [Auto Complete](editing/auto-complete.md) and [Syntax and Error Checking](editing/analysis.md) for usage.

For command results and errors, open the **Anno Modding Tools** output channel.

## Large Workspaces

To speed up scans, exclude non-mod content with `anno.scanExclude`. Separate workspace-relative globs with semicolons:

```json
"anno.scanExclude": "data/raw; **/renders"
```

Reload the window after changes.

## Model Preview

[glTF Tools](https://marketplace.visualstudio.com/items?itemName=cesium.gltf-vscode) can preview exported glTF models in VS Code.
