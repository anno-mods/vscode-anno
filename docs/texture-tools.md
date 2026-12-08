# Texture Conversion

Open a `.dds` file to view it directly in **Anno DDS Viewer**. The viewer preserves
the image size and alpha channel, with a checkerboard behind transparent pixels.
Use **Fit** or choose a zoom percentage. External file changes refresh the image.
Decoded images stay in the extension cache; the DDS file is unchanged.

The viewer opens by default unless another editor association is configured.
Use **Reopen Editor With… → Anno DDS Viewer** to choose it manually.

Right-click a file in the Explorer and choose:

- **Anno: Convert to BC7_UNORM DDS** for PNG → DDS.
- **Anno: Convert to PNG** for DDS → PNG.

For automatic texture conversion and LOD generation during deployment, see [Deploy Mods](tools/deploy.md#conversions).
Normal and metal textures use channel packing; exporting DDS to PNG preserves the stored channels rather than unpacking them.

The converters are included in the plugin. See [Platforms](platforms.md) for system requirements.
