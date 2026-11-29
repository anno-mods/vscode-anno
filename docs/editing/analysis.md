# Syntax and Error Checking

??? info "Requires game path configuration."
    --8<-- "snippets/game-path-required.md"

![screenshot of vscode with basic overview](./images/overview.png)

## GUID Annotation

Displays name and template name of GUIDs.

Reference annotations use the same property metadata as completion and hover, including literal reference-valued variables. A numeric value or familiar tag name alone does not make a field a reference. Asset identity labels and explicit ModOp GUID selectors are handled separately. Unknown fields and unavailable metadata do not produce guessed reference annotations.

This feature will also consider Mod GUIDs, if they are either:
- part of your own mod
- part of a dependency mentioned in `modinfo.json` and installed into the game's `mods/` folder

## Live Analysis

The live analysis applies your mod on save to the game and provides error and performance information.

## Syntax Check

In **Anno ModOps XML** mode, syntax and template checks run while you type. Unknown properties and fields, invalid choices and numeric values, and duplicate singleton fields are errors. A known property added to an asset whose template does not list it is a warning; omitted template properties are allowed because patches and inherited assets are partial.

Text is rejected inside known properties and containers that require child elements. Literal variable values are checked against their declared type when `IsVariable` is `0`; named variables remain valid when it is `1`.

If the required game metadata cannot be loaded, a warning explains that template validation is unavailable. XML syntax checking continues, while semantic checks and asset-value suggestions wait for metadata to recover. Check the configured game path and ensure the required archives are present. The warning clears when metadata becomes available again.

Checks use declared game metadata. Property hints filter suggestions while retaining uncertain mod candidates and an explicit all-assets search. Pools qualify through their own declared properties, not their contents. These hints do not reject otherwise valid GUIDs. Unsupported metadata types remain permissive rather than receiving guessed errors. Existing checks for common modding problems, such as outdated pools, remain active.

When mod-template evaluation is unresolved, a warning explains that the effective template context is incomplete. Unknown-template and property-membership checks remain conservative until it can be evaluated, while unrelated field and XML checks continue.

The live analysis on save still runs annomod to verify patch execution and matching; this complements the template checks.

## Show Diff

The diff view shows affected assets before and after patching.

![](./images/xmltest-compare.gif)

There are multiple ways to open the diff view:

- ModOps (selection): Right-click inside a `ModOp`, or a selection text spanning multiple ModOps, then choose `Anno: Show Diff (Selection)`
- Single file: Right-click a patch file (`assets.xml`, `templates.xml` or `*.include.xml`, `export.bin.xml`) and choose `Anno: Show Diff`
- All assets: Right-click on the `modinfo.json` and choose `Anno: Show Diff (Assets)`

??? tip "Press ++ctrl++ + ++shift++ + ++o++ to navigate between assets quickly."
    This opens the editor's symbol picker (a dropdown listing all assets by name).

??? info "`LoadAfter` and development dependencies are applied before the diff."
    The diff is computed **after** applying:

    - any development dependencies (`Development.Dependencies`), and
    - any dependency that appears in both `Dependencies.Require` and `Dependencies.LoadAfter`.

    See: [Dependencies](https://jakobharder.github.io/anno-mod-loader/modinfo/#dependencies) and [Development Info](https://jakobharder.github.io/anno-mod-loader/modinfo/#development-info).
