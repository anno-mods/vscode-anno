# Auto Complete

??? info "Requires game path configuration."
    --8<-- "snippets/game-path-required.md"

## GUID Conversion

![](./images/guid-utils.gif)

Fields that reference assets offer GUIDs matching the properties or templates declared in the game metadata. Matching properties come from effective template definitions, serialized asset properties and base assets. Unknown or mod-defined templates do not bypass a missing required property. For template-name restrictions, a custom template can appear as a labelled fallback when its known properties include the meaningful properties of an allowed template; a shared `Standard` property alone is insufficient. Evidence-backed candidates affected by unresolved changes appear afterwards with an explanation. Pools follow the same rules as other assets: their own template and properties must match, rather than the properties of their contents. Known unrelated assets are omitted from the normal list. Choose **Search all assets…** to search every indexed GUID by number, name, template or mod; an explicitly typed GUID remains available even when it falls outside the suggested restrictions. ModOp GUID selectors also offer asset suggestions. `Standard/GUID` offers the next GUID from your configured range.

Trigger the list manually with `Ctrl` + `Space`.

For an explicit lookup outside the normal suggestions, run **Anno: Insert GUID from All Assets** from the Command Palette. This searches the complete current game and loaded mod index and inserts the selected GUID at your selection.

## Auto Completion

![](./images/autocompletion.gif)

Use the **Anno ModOps XML** language mode for both Anno 117 and Anno 1800. Red Hat XML and XSD files are not required. Workspace setup assigns this mode to both games’ configuration paths and include files. Explicit user language overrides are preserved.

Press `Ctrl` + `Space` inside an asset or property, including blank lines, partial tags and empty values. Suggestions include template names, template properties, nested fields, vector entries, dataset choices, flags and compatible GUIDs. Existing singleton fields are omitted from child suggestions.

Ordinary text and numeric fields return no suggestions. Hover over a field or value to see its type, description, default and available bounds. Boolean and enum fields still offer their valid values. Generic word-based suggestions are disabled by default for Anno ModOps XML; an explicit user setting can override this.

Inline `AutoCreateAsset` template names use the same property-based compatibility rules as GUID suggestions. Known unrelated mod templates are omitted and rejected by validation; custom templates with a compatible property shape remain available with a fallback explanation.

Context comes from explicit templates, base assets, and supported ModOp selectors and paths. Ambiguous XPath contexts use conservative suggestions and validation.

Supported selectors include descendant paths such as `//Cost`, predicates that filter values or attributes, and wildcard children resolved through the property metadata. Positive `self::` alternatives can narrow wildcard matches. When several definitions remain possible, child suggestions combine their fields; GUID suggestions and annotations require agreement that the value is a reference. Validation reports a problem only when the candidate definitions rule it out. Unsupported or oversized selectors remain uncertain.

Selector caches are bounded and shared across documents. They retain small parsed paths and schema lookups, rather than a cache for each ModOp or copies of game assets.

Template metadata and GUIDs are read from the configured game installation or extracted data for both games, including text and audio assets. Parsed metadata and GUID indexes are cached in VS Code extension storage. Source signatures are checked on startup/use; new, replaced or removed Anno 117 patch RDAs invalidate the metadata cache. An unchanged startup reuses cached data without reparsing the XML. The first load after an update rebuilds the affected caches.

Archive extraction, XML indexing and persistent cache loading run in a pool of at most two background workers. Native mod-template evaluation runs asynchronously. GUID features wait for the shared load while the extension host remains available for other work; cancelling one request does not cancel another request's shared load.

Mod GUID suggestions track each source file. Editing, renaming or deleting an asset removes its old entry; removing an override reveals the underlying dependency or vanilla definition. Incomplete XML keeps the last valid snapshot until the document is parseable. Closing an unsaved document restores the on-disk definitions.

Ordinary files in the same mod share a symbol snapshot. When duplicate GUID definitions require active-file precedence, the source retains at most three context snapshots and evicts the least recently used. Manifest saves and external manifest changes refresh dependency scopes and game selection.

Template definitions include the relevant mod and dependency patches evaluated by the native mod loader, including conditions, includes, replacements and removals. These effective template views are cached. If the changes cannot be evaluated reliably, the extension reports the uncertainty and retains candidates supported by available property or template evidence. It does not expand the normal list to every asset; unproven candidates remain accessible through **Search all assets…**. Scalar edits do not make an asset's property capabilities uncertain. Template restrictions guide suggestions; they do not make other numeric GUIDs invalid.

## Auto Include

Use `auto include` (`Ctrl` + `Space`) in `assets.xml` or `assets_.xml` to insert:

```xml
<!-- auto include: assets_*.xml -->
<!-- /auto include -->
```

Matching files are included alphabetically between the comments.
Patterns are relative to the XML file. Use `**/assets_*.xml` for subfolders.
Only the block is updated. Manual includes and the containing file are skipped.
