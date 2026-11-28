# Auto Complete

??? info "Requires game path configuration."
    --8<-- "snippets/game-path-required.md"

## GUID Conversion

![](./images/guid-utils.gif)

Fields that reference assets prioritize GUIDs matching the properties or templates declared in the game metadata. Other assets remain available because pools and indirection can also be valid references. ModOp GUID selectors also offer asset suggestions. `Standard/GUID` offers the next GUID from your configured range.

Trigger the list manually with `Ctrl` + `Space`.

## Auto Completion

![](./images/autocompletion.gif)

Use the **Anno ModOps XML** language mode for both Anno 117 and Anno 1800. Red Hat XML and XSD files are not required. Workspace setup assigns this mode to both games’ configuration paths and include files. Explicit user language overrides are preserved.

Press `Ctrl` + `Space` inside an asset or property, including blank lines, partial tags and empty values. Suggestions include template names, template properties, nested fields, vector entries, dataset choices, flags and compatible GUIDs. Existing singleton fields are omitted from child suggestions.

Ordinary text and numeric fields return no suggestions. Hover over a field or value to see its type, description, default and available bounds. Boolean and enum fields still offer their valid values. Generic word-based suggestions are disabled by default for Anno ModOps XML; an explicit user setting can override this.

Context comes from explicit templates, base assets, and supported ModOp selectors and paths. Ambiguous XPath contexts use conservative suggestions and validation.

Template metadata and GUIDs are read from the configured game installation or extracted data for both games, including text and audio assets. Parsed metadata and GUID indexes are cached in VS Code extension storage. Source signatures are checked on startup/use; new, replaced or removed Anno 117 patch RDAs invalidate the metadata cache. An unchanged startup reuses cached data without reparsing the XML. The first load after an update rebuilds the affected caches.

Mod GUID suggestions track each source file. Editing, renaming or deleting an asset removes its old entry; removing an override reveals the underlying dependency or vanilla definition. Incomplete XML keeps the last valid snapshot until the document is parseable. Closing an unsaved document restores the on-disk definitions.

Definitions currently come from vanilla game metadata; edits to template definitions made by mods are not applied to this metadata registry.

## Auto Include

Use `auto include` (`Ctrl` + `Space`) in `assets.xml` or `assets_.xml` to insert:

```xml
<!-- auto include: assets_*.xml -->
<!-- /auto include -->
```

Matching files are included alphabetically between the comments.
Patterns are relative to the XML file. Use `**/assets_*.xml` for subfolders.
Only the block is updated. Manual includes and the containing file are skipped.
