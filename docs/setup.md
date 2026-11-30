# Setup

## Game Paths

Open Settings and search for `anno`. Each game has its own settings:

| Game | Game Path | Mods Folder |
| --- | --- | --- |
| Anno 117 | `anno.117.gamePath` | `anno.117.modsFolder` |
| Anno 1800 | `anno.1800.gamePath` | `anno.1800.modsFolder` |

**Game Path** can point to your game installation, an RDA archive folder, or extracted game data.

- **Anno 117:** an installation or archive root contains `maindata/config.rda` and any `maindata/zz_patchfiles_*.rda` files.
- **Anno 1800:** use the installation containing `maindata/data*.rda`, or a folder of selected `.rda` files.

For example: `C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 1800`.

For extracted data, select the folder containing `data/`, with assets at:

| Game | Assets path |
| --- | --- |
| Anno 117 | `data/base/config/export/assets.xml` |
| Anno 1800 | `data/config/export/main/asset/assets.xml` |

Keep extracted data separate from archives: when both are present, extracted data takes precedence.

**Mods Folder** is used for deployment and dependency lookup.
Anno 117 defaults to `<Game Path>/mods/` for installations and archive roots.
Set it explicitly for Anno 1800 or extracted data.

## Completion and Validation

Opening a mod workspace configures these features automatically:

- JSON completion and validation for `modinfo.json` and `modinfo.jsonc`.
- **Anno ModOps XML** mode for both games' configuration paths and `*.include.xml` files.

The game path is required for template and GUID suggestions. Red Hat XML and XSD files are not required.

To disable automatic workspace configuration, use `anno.workspaceSchemas` for JSON schemas and `anno.workspaceCustomXmlLanguage` for XML language assignments. Existing language overrides are preserved.

See [Auto Complete](editing/auto-complete.md) and [Syntax and Error Checking](editing/analysis.md) for usage.
For command results and errors, open the **Anno Modding Tools** output channel.

## Model Preview

[glTF Tools](https://marketplace.visualstudio.com/items?itemName=cesium.gltf-vscode) can preview exported glTF models in VS Code.
