# Working with Models

This extension uses [rdm4](https://github.com/lukts30/rdm4) in the background to do the conversion from glTF to RDM.
One upstream binary handles ordinary models, animations and plants on Windows
x64, macOS ARM64 and Linux x64. Plants selected by `plantPattern` require glTF
`COLOR_0` and `COLOR_1` vertex colors. The former fake-plant conversion from skin
weights is retired; export both color attributes when updating older models.

Most of the conversion magic on top is based on naming conventions.

## Output

The extension generates the following output from a single glTF file:

- *&lt;model-file-name&gt;*_lod0.rdm .. *&lt;model-file-name&gt;*_lod9.rdm
  - Number of LODs depends on your `annomod.json` configuration and what the model contains.
  - *&lt;model-file-name&gt;*.rdm if LODs are disabled. 
- *&lt;anim&gt;*.rdm
  - *anim* is the name of bones node in glTF / Armature node in Blender.

## Model Conventions

If you have only a single mesh, or use separate files for your LODs, then you don't need to worry about anything.

If you want to use the LOD extraction, the model needs to follow a few conventions:

- For the LOD extraction, meshes (or their parent node) named `*_lod0` to max `*_lod9` will be used.
- If `*_lod0` is not available, the first mesh will be used instead for LOD 0.
- Further LODs without matching mesh name will be skipped.

- ⚠ Enable export of **tangents** in Blender. They are disabled by default.

## Models with Animation

- joints exported
- Named `node`s with bones as children
  - Armature in Blender
  - the name will be used for output file name
- `animation`s where joints point to the bones
  - Armature modifier in Blender, matching names in bones and vertex groups.
- 1 `skin`
  - Even if you have multiple animations, only one should be actively linked to the model. The others just have to follow the same bone names.

## Model Requirements

- LOD 0 and other LODs must have same vertex format e.g. `P4h_N4b_G4b_B4b_T2h_I4b`
- `NumBonesPerVertex` in the .cfg file must be 1 in case of animations and `P4h_N4b_G4b_B4b_T2h_I4b`.
- LOD 0 must be created with `--animation` or otherwise it won't show up in the game, the other LODs can be created without.

## Example Screenshot

![](./images/working-with-models.png)
