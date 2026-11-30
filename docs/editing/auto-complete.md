# Auto Complete

??? info "Requires game path configuration."
    --8<-- "snippets/game-path-required.md"

## GUID Suggestions

![](./images/guid-utils.gif)

Press ++ctrl+space++ in a reference field or ModOp GUID selector to choose an asset by name.
Suggestions include the current game's assets, your mod, and its dependencies.

Suggestions are filtered for the field. Choose **Search all assets…** for other GUIDs, or run **Anno: Insert GUID from All Assets** from the Command Palette.
A GUID outside the suggestions can still be valid.

In `Standard/GUID`, completion offers the next number from `anno.117.autoGuid` or `anno.1800.autoGuid`.

## XML Completion

![](./images/autocompletion.gif)

Use **Anno ModOps XML** mode for either game. Press ++ctrl+space++ inside an asset or property to suggest:

- Templates and properties
- Nested fields and list entries
- Boolean values, choices, and flags
- Compatible GUIDs

Hover over a field to see its type, description, default, and bounds.
Plain text and numeric fields have no value suggestions.

Completion also works in partial tags, empty values, and supported ModOp paths.
When a selector or template change is ambiguous, suggestions may be limited or labelled as uncertain.

## Auto Include

Use `auto include` (++ctrl+space++) in `assets.xml` or `assets_.xml` to insert:

```xml
<!-- auto include: assets_*.xml -->
<!-- /auto include -->
```

Matching files are included alphabetically between the comments.
Patterns are relative to the XML file. Use `**/assets_*.xml` for subfolders.

Only the block is updated. The containing file is excluded, and duplicate includes in the same execution context are skipped.
Separate conditional groups keep their own includes.
