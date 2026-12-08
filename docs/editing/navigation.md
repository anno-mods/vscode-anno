# Navigation

![](./images/navigation.gif)

## Browse Game Files

When the workspace contains an Anno mod and its game path is configured,
Explorer automatically adds a read-only game-data folder for that game.
It supports RDA archives and extracted data. Archive folders show the merged
files with patch priority applied, without extracting them to disk.

Expand folders and open files as needed. DDS images and Anno 1800 CFG models
can be previewed directly from the game-data folder.
Disable **Anno: Show Game Files** to hide these folders.
Workspace search does not search the virtual game-data folders.
These folders stay hidden if the installed tools do not support game-data browsing.

Adding game data to a single-folder window creates a multi-root workspace.
VS Code restarts extensions once during this transition. Save the workspace
if you want to keep its layout. The game-data folder is available inside
VS Code; terminal commands still use the local filesystem.

## Jump to Asset

Right click on any GUID and select `Go to Definition` or press ++f12++ to jump to the related mod or vanilla asset.

Assets come from the configured game data, your current mod, and its direct and indirect dependencies.
Dependencies can be in the workspace or the game's `mods/` folder.

??? info "Configure game and mods paths."
    --8<-- "snippets/game-path-required.md"

    --8<-- "snippets/mods-folder-required.md"

!!! tip "Press ++ctrl++ + ++t++ to search and quickly jump to an asset."

## InfoTip Type Annotations

Anno 1800 InfoTip XML shows descriptive labels beside known numeric
`ElementType`, `OperatorType`, `CompareOperator` and `ResultType` values,
including their nested wrappers.
For example, `InfoElement` type `8` shows `Container`, and operator `1` shows `Or`.
Empty operator elements show their default, `And`.
Empty comparisons show `Equal`, and empty result types show `Bool`.

Files beneath an `infotips/` folder are recognised at any depth, including
`infotips/**/*.include.xml`. Files named `export.bin.xml`, read-only InfoTip
documents, and XML with `InfoTipData` structures or InfoTip XPath targets are
also recognised.

The numeric XML stays unchanged. Labels use the documented Anno 1800 meanings;
unknown values remain unlabelled. Anno 117 keeps its named enum format.

## Outline

![](./images/outline.png){ width="300" align="right" }

The plugin has custom outlines for ModOp patches and CFG & IFO files.

Clicking on an outline entry navigates the cursor to the corresponding position in the document.

!!! tip "Open Outline"
    Press ++ctrl++ +  ++alt++ + ++b++ and go to the tab `Outline`.

    Or alternatively, ++ctrl++ + ++shift++ + ++o++ to just jump to a section.

<div style="clear: both;"></div>

### Naming Sections

=== "Code"
    ```xml
    <ModOps>
      <!-- # Section 1 -->
      <Group />
      <ModOp Type="add"/>

      <!-- # Section 2 -->
      <ModOp Type="remove"/>
    </ModOps>
    ```
=== "Result"
    ![](./images/outline-named-section.png){ width="500" }

### Naming Groups

=== "Code"
    ```xml
    <ModOps>
      <Group />

      <!-- This group has a name -->
      <Group />
    </ModOps>
    ```
=== "Result"
    ![](./images/outline-named-group.png){ width="500" }
