# Preview Models

Open an Anno 1800 `.cfg`, `.cfg.yaml`, or `.prp` file and click **Open Preview**
in the top-right editor toolbar. The preview opens in the same editor group.
You can also run **Anno: Open Preview** or use the file's context menu.

Set **Anno 1800: Game Path** to your game installation, RDA folder, or extracted
files so the preview can load vanilla models and textures. The preview also reads
files from the current mod and its resolved dependencies.

For `.cfg.yaml` variants, the preview reads `variant.source` and applies its CFG
modifications in memory. Relative source paths and `${annoRda}` game-data sources
are supported. No generated CFG is required. Unsaved YAML edits are included when
opening or refreshing the preview.

Drag to orbit, scroll to zoom, and use **Reset** to reset the camera and fit the model.
Save the CFG or one of its referenced CFG, YAML, IFO, glTF, buffer, or texture files
to update the preview. Archive changes also refresh it. Use **Refresh** to include
unsaved edits. Your camera position stays in place during updates.
Missing files appear under **preview warnings**.

The preview displays main geometry immediately, then adds diffuse textures.
Referenced props and nested CFGs load afterward with gray materials.
Their textures are skipped. The camera stays in place as props appear; use
**Reset** to fit the complete model.
Use **Props** and **Foliage** to control visibility. Foliage is hidden initially
because its untextured transparency cards can obscure the model.

**Ground decal** shows the CFG's terrain decal at ground level. Turn it off to
inspect foundations and other geometry beneath the surface.
**Construction area** shows the companion IFO's `BuildBlocker` outline. Its thicker
line stays visible over the decal. YAML variants use their own IFO when available,
otherwise inherit the source IFO and apply `variant.ifo` modifications.
These controls are disabled when the corresponding data is unavailable.

The preview does not display animations, particles, or the game's shaders and lighting.
The preview prefers a matching source glTF beside the model's `rdm` folder or
inside it. It selects LOD0 directly and uses RDM conversion when no source glTF
is available. A glTF with multiple meshes needs one mesh named `*_lod0`
(optionally followed by a Blender numeric suffix). Shared glTF files can also
contain named parts: the preview resolves the builder's
`<filename><part>_lod0.rdm` names to the matching `<part>_lod0` node or mesh.

Generated models and textures stay in the extension's disposable cache.
