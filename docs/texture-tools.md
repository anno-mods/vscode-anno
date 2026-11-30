# Texture Conversion

Right-click a file in the Explorer and choose:

- **Anno: Convert to BC7_UNORM DDS** for PNG → DDS.
- **Anno: Convert to PNG** for DDS → PNG.

For automatic texture conversion and LOD generation during deployment, see [Deploy Mods](tools/deploy.md#conversions).
Normal and metal textures use channel packing; exporting DDS to PNG preserves the stored channels rather than unpacking them.

The converters are included in the plugin. See [Platforms](platforms.md) for system requirements.
