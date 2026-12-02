# Anno Modding Tools

Tools to create mods for Anno 2070, Anno 1800 and Anno 117: Pax Romana.

- [Get Started](https://anno-mods.github.io/vscode-anno/get-started/)
- [Documentation](https://anno-mods.github.io/vscode-anno)
- [CHANGELOG](./CHANGELOG.md)

Also checkout the tutorials and guides in the [community modding guide](https://github.com/anno-mods/modding-guide#readme).

## Community GUID ranges

GUID hovers use separate community reservation lists for Anno 1800 and Anno 117.
Bundled ranges are available immediately; newer copies are cached in VS Code extension storage.
The extension checks the public [GuidRanges repository](https://github.com/anno-mods/GuidRanges)
on `raw.githubusercontent.com` in the background at most once daily while active, without sending workspace contents.
Updates apply to subsequent hovers without reloading. Offline or failed updates keep the existing ranges and do not show notifications.
Disable `anno.guidRanges.autoUpdate` in user settings to prevent these requests.

## Game settings

Game settings use matching keys: `anno.117.gamePath`, `anno.117.modsFolder`, and
`anno.117.autoGuid`, with `anno.1800.*` and `anno.2070.*` equivalents. Game paths
accept installations, RDA archive folders, or extracted game data.

Anno 2070 uses `"Anno": 5` in modinfo. Diffs use the native 2070 adapter and share the 117 ModOp syntax.
Build the updated local annomod reader for 2070 archives; see [native tool development](tools/docs/native-tools.md).

On activation, the extension moves `anno.rdaFolder`, `anno.modsFolder`, and
`anno.autoGuid` to their new Anno 1800 keys at the same user, workspace, or folder
scope. Explicit new values are preserved. Legacy keys are removed only after the
new value is saved, so resetting a setting stays reset. Legacy keys remain
supported as fallbacks when migration cannot write settings. Within each scope,
the new key takes precedence; normal folder/workspace/user precedence still applies.

## Native mod builds

Build and Deploy invokes `annomod build`, using the same native tools as pipelines.
Mod repositories can download the versioned annomod-tools bundle and build without
Node/npm. See [Deploy Mods](docs/tools/deploy.md) and [native tool setup](docs/platforms.md).

## Credits

This is a personal project and not an official product of Ubisoft.
Anno is a trademark of Ubisoft Entertainment in the US and/or other countries.

Special thanks go to the original author of the modloader:

- https://github.com/magicalcookie/anno1800-mod-loader

Big thanks go to the external projects I'm using for this extension:

- rdm4 - https://github.com/lukts30/rdm4
- gltf-import-export - https://github.com/najadojo/gltf-import-export
- annomod - https://github.com/jakobharder/anno-mod-loader
- annotex - forked from https://github.com/richgel999/bc7enc_rdo
