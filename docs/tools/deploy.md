# Deploy Mods

??? info "Requires mods folder configuration."
    --8<-- "snippets/mods-folder-required.md"

Build and Deploy uses the same native `annomod build` command as pipelines.
It converts and copies files according to `modinfo.json` or `modinfo.jsonc`.

- automatically convert files like `.png` or `.gltf` to their Anno formats
- copy only wanted files into a separate mod folder (keeps mod output clean)
- create skins of `.cfg` files without duplicating them

## How to call

### From Visual Studio Code

- The status bar shows a button with Anno version and mod ID.
  Click that to deploy the mod to your configured `mods/` folder.
- Alternatively, press ++f1++ to select a mod from your workspace.

### From Terminal or GitHub actions

Download the matching platform bundle from the
[annomod releases](https://github.com/jakobharder/anno-mod-loader/releases).
Keep `annomod`, `rdm4-bin`, and `annotex` together; the build command finds its
converters beside the executable. No Node or npm installation is needed.

```sh
.tools/annomod build "mods/**/modinfo.json" --output out
```

On Windows, use `.tools/annomod.exe`. For CI, vendor the release's
`tools/fetch_build_tools.py` helper into your mod repository and pin the version:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-python@v5
  with:
    python-version: '3.x'
- run: python .github/fetch_build_tools.py --version v3.0.0-alpha.1 --output .tools
- run: .tools/annomod build "mods/**/modinfo.json" --output out
```

Add `--package "{name}-{version}.zip"` to build release archives in the same command.
The filename template is required and supports `{id}`, `{name}`, and `{version}`.
One archive per explicitly selected mod is written under `--output`, using that
mod's metadata version and containing its deployed folder and nested bundles.
The old npm `buildMod` entry point is deprecated and forwards to the same native
command.

`--output` supplies `${annoMods}`: pointing it at the game's mods directory
performs deployment. Existing `Development.DeployPath` configuration still
controls the individual mod's destination. The VS Code action supplies its
configured mods folder and `--refresh-assets` to invalidate the game cache.
Build logs stream to **Anno Modding Tools**; cancel the progress notification to
request native cleanup and stop active converters. If the final deployment commit
has already started, it finishes to keep installed output consistent. Mods completed
earlier in a multi-mod deployment remain installed.

Source-local `.modcache/` stores fingerprints, downloaded bundles and temporary
conversion results. Native builds use a separate `native-v1` cache namespace.
`.vanilla/` provides referenced game files when extracted game data is unavailable.
An extracted source supplied with `--anno-rda` can refresh those snapshots.

## Download Sub-Mods

You can automatically bundle sub-mods and shared files using URLs in `ModDependencies` and `Development.Bundle`. For example:

=== ":material-pillar: 117"
    ```json title="modinfo.json"
    {
      // ..
      "Dependencies": {
        "Require": [
          "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
        ],
      },
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-city-jakob.zip",
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-industry-jakob.zip"
        ]
      }
    }
    ```
=== ":material-factory: 1800"
    ```json title="modinfo.json"
    {
      // ..
      "ModDependencies": [
        "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
      ],
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-city-jakob.zip",
          "https://github.com/anno-mods/shared-jakob/releases/download/v4.9.4/decals-industry-jakob.zip"
        ]
      }
    }
    ```

Both options download the file and extract the content into your mod.

`Development.Bundle` does not add a dependency.

URLs in `ModDependencies` are a shotcut for the following where the URL is bundled and the zip file name is used as a dependency:

=== ":material-pillar: 117"
    ```json title="modinfo.json"
    {
      // ..
      "Dependencies": {
        "Require": [
          "shared-pools-and-definitions"
        ],
      },
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
        ]
      }
    }
    ```
=== ":material-factory: 1800"
    ```json title="modinfo.json"
    {
      // ..
      "ModDependencies": [
        "shared-pools-and-definitions"
      ],
      "Development": {
        "Bundle": [
          "https://github.com/anno-mods/shared-resources/releases/download/v10.10/shared-pools-and-definitions.zip"
        ]
      }
    }
    ```

## Change Output Path

The default folder name is `[Category] Name`, saved to your `mods/` folder.

You can change that in the `modinfo.json`:

```jsonc
{
  // ... the usual modinfocontent
  "Development": {
    "DeployPath": "${annoMods}/${modName}"
  }
}
```

Use `${modName}` to get `[Category] Name` created from `modinfo.Category.English` and `modinfo.ModName.English`.

Use `${annoMods}` to get your local Anno `mods/` directory set in the Extension configuration.

## Conversions

The following are the default conversion if you use a normal `modinfo.json` file:

Type | Pattern | Action
---|---|---
Texture | `_diff.png`, `_metal.png`, `_norm.png`, `_height.png`, `_rga.png` | Create DDS textures with 3 LODs.
Icon | `icon*.png` | Copy PNG and create DDS textures LODs as needed.
Feedback | `.cf7` | Convert to `.fc`.
Models | `.gltf` | Extract and convert models with the name `_lod0` etc. to individual `.rdm` files.
Skin | `.cfg.yaml` | Generate `.cfg`, `.ifo`, `.fc`.
Other | `.cfg`, `.ifo`, `.prp`, `.fc`, `.rdm`, `.dds`, `.rdp`, `.fx`, `.bnk` | Copy.
Config | `data/config/*` | Copy.
Readme | `README.md` | Copy; the default description references `file::README.md`.
Banner | `banner.png`, `banner.jpg` | Copy.
