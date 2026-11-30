# Navigation

![](./images/navigation.gif)

## Jump to Asset

Right click on any GUID and select `Go to Definition` or press ++f12++ to jump to the related mod or vanilla asset.

Assets come from the configured game data, your current mod, and its direct and indirect dependencies.
Dependencies can be in the workspace or the game's `mods/` folder.

??? info "Configure game and mods paths."
    --8<-- "snippets/game-path-required.md"

    --8<-- "snippets/mods-folder-required.md"

!!! tip "Press ++ctrl++ + ++t++ to search and quickly jump to an asset."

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
