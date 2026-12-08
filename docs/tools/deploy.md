---
render_macros: false
---

# Deploy Mods

??? info "Requires mods folder configuration."
    --8<-- "snippets/mods-folder-required.md"

Deploy converts source files to Anno formats and copies them to your `mods/` folder.
Build settings come from `modinfo.json` or `modinfo.jsonc`.

## Deploy

### From Visual Studio Code

- The status bar shows a button with Anno version and mod ID.
  Click that to deploy the mod to your configured `mods/` folder.
- Alternatively, press ++f1++ and run `Anno: Deploy Mod` to select a mod from your workspace.

Build results appear in the **Anno Modding Tools** output channel. Cancel the progress notification to stop a build. A deployment already being committed finishes to keep the installed mod consistent.

### From Terminal or GitHub Actions

Download the matching platform bundle from the
[annomod releases](https://github.com/jakobharder/anno-mod-loader/releases).
Keep `annomod`, `rdm4-bin`, and `annotex` together; the build command finds its
converters beside the executable. No Node or npm installation is needed.

```sh
.tools/annomod build "mods/**/modinfo.json" --output out
```

On Windows, use `.tools/annomod.exe`. For CI, use
[anno-mod-build](https://github.com/jakobharder/anno-mod-build), which selects the CLI version:

```yaml
- uses: actions/checkout@v4
- uses: jakobharder/anno-mod-build@v1
  with:
    mods: "mods/**/modinfo.json"
    package: ${{ github.ref_type == 'tag' }}
```

Use the action's `shared` input for shared mods packaged as `ModID.zip`.
Packaging requires a nonempty README chapter matching each mod's `Version`.

For terminal builds, add `--package "{name}-{version}.zip"` to create release archives.
The filename template is required and supports `{id}`, `{name}`, and `{version}`.
Each selected mod gets an archive under `--output`, including its bundled sub-mods.

`--output` selects the deployment folder. To build without deploying, use a separate folder such as `out`.
Use `--anno-rda <folder>` to supply extracted game data for reskins.

## Download Sub-Mods

Put a ZIP URL in your required dependencies to download and bundle it.
The ZIP filename becomes the dependency's ModID.

=== ":material-pillar: 117"
    ```json title="modinfo.json"
    {
      "Dependencies": {
        "Require": [
          "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
        ]
      },
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-city-jakob.zip"
        ]
      }
    }
    ```
=== ":material-factory: 1800"
    ```json title="modinfo.json"
    {
      "ModDependencies": [
        "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
      ],
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-city-jakob.zip"
        ]
      }
    }
    ```

`Development.Bundle` downloads and bundles files without adding a required dependency.

## Change Output Path

The default folder name is `[Category] Name` under the selected output folder.

You can change that in the `modinfo.json`:

```jsonc
{
  // ... other mod settings
  "Development": {
    "DeployPath": "${annoMods}/${modName}"
  }
}
```

Use `${modName}` to get `[Category] Name` created from `modinfo.Category.English` and `modinfo.ModName.English`.

Use `${annoMods}` to get your local Anno `mods/` directory set in the Extension configuration.

## Conversions

Default conversions during deployment:

Type | Pattern | Action
---|---|---
Texture | `_diff.png`, `_metal.png`, `_norm.png`, `_height.png`, `_rga.png` | Create DDS textures with 3 LODs.
Icon | `icon*.png` | Copy PNG and create DDS textures LODs as needed.
Feedback | `.cf7` | Convert to `.fc`.
Models | `.gltf` | Extract and convert models with the name `_lod0` etc. to individual `.rdm` files.
Skin | `.cfg.yaml` | Generate `.cfg`, `.ifo`, `.fc`.
Other | `.cfg`, `.ifo`, `.prp`, `.fc`, `.rdm`, `.dds`, `.rdp`, `.fx`, `.bnk` | Copy.
Config | `data/config/**`, `data/base/config/**`, `*.include.xml` | Copy.
Readme | `README.md` | Copy; the default description references `file::README.md`.
Banner | `banner.png`, `banner.jpg` | Copy.
