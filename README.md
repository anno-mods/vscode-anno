# Anno Modding Tools

Tools to create mods for Anno 1800 and Anno 117: Pax Romana.

- [Get Started](https://anno-mods.github.io/vscode-anno/get-started/)
- [Documentation](https://anno-mods.github.io/vscode-anno)
- [CHANGELOG](./CHANGELOG.md)

Also checkout the tutorials and guides in the [community modding guide](https://github.com/anno-mods/modding-guide#readme).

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

- annomod provides FC/CF7 conversion compatible with AnnoFCConverter files.
- annotex - forked from https://github.com/richgel999/bc7enc_rdo
- gltf-import-export - https://github.com/najadojo/gltf-import-export
- rdm4 - https://github.com/lukts30/rdm4
- annomod - https://github.com/jakobharder/anno-mod-loader
