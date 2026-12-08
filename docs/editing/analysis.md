# Syntax and Error Checking

??? info "Requires game path configuration."
    --8<-- "snippets/game-path-required.md"

![screenshot of vscode with basic overview](./images/overview.png)

## GUID Annotation

Reference fields show the asset's name and template beside its GUID.
Assets come from game data, your mod, and dependencies found in the workspace or mods folder.

## Live Analysis

On open or save, live analysis tests your patch against game data and reports errors and ModOp timings.

Disable it with `anno.liveModopAnalysis.validate`.
Set `anno.liveModopAnalysis.warningThreshold` to change which timings are highlighted, in milliseconds.

## Check Mod

Run `Anno: Check Mod` from the command palette or right-click `modinfo.json` or
`modinfo.jsonc`. It checks saved files, including metadata, XML, includes and
GUID reservations. Errors and warnings appear in Problems with file and line links.
Run the command again after fixing them to refresh the results.

Configured game data and installed or workspace dependencies are used for patch
checks. Without them, the remaining checks still run; skipped checks are listed
in the Anno Modding Tools output. The progress notification can cancel a check.
Disabling `anno.guidRanges.autoUpdate` uses the CLI's bundled GUID registry.

## Syntax Check

In **Anno ModOps XML** mode, checks run while you type:

- XML syntax, unknown properties and fields
- Invalid values and duplicate fields
- Text inside fields that require child elements
- Common modding problems, such as missing files

Adding a known property outside its template produces a warning. Omitted properties are allowed.
GUID suggestions are filtered for the field; these filters do not make other numeric GUIDs invalid.

If template validation is unavailable, check your game path and archives. XML syntax checking continues.
A warning about unresolved mod templates may require saving template files or fixing their includes and dependencies.

## Show Diff

The diff view shows affected assets before and after patching. Other XML files, such as `camera.xml`, show the full document and use the same path relative to the mod’s `data` folder.

![](./images/modop-diff.gif)

- **Selected ModOps:** right-click inside a ModOp or select several, then choose `Anno: Show Diff (Selection)`.
- **Single file:** right-click a patch file and choose `Anno: Show Diff`.
- **All assets:** right-click `modinfo.json` or `modinfo.jsonc` and choose `Anno: Show Diff (Assets)`.

??? tip "Press ++ctrl+shift+o++ to navigate between assets."
    This opens the editor's symbol picker.

??? info "Dependencies are applied before the diff."
    Prepatches include dependencies declared as both required and loaded before your mod:

    - Anno 117: `Dependencies.Require` and `Dependencies.LoadAfter`
    - Anno 1800: `ModDependencies` and `LoadAfterIds`

    This also includes their dependencies when declared the same way.
