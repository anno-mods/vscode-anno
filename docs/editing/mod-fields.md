# Mod alignment fields

Some mods add XML fields for other mods to select with XPath. These fields have
editor definitions even though they are not engine properties. They participate
in validation, Ctrl+Space completion, and hover documentation at their declared
locations. Misspelled names and invalid values still produce diagnostics.

Definitions activate for the catalog's own ModID and mods that declare it in
their dependency metadata. For Anno 1800 this includes `ModDependencies`,
`LoadAfterIds`, and development/optional dependencies. An installed copy is not
required to recognize a declared dependency's fields. Anno 117 uses its own
dependency metadata; the bundled shared-pools catalog applies only to Anno 1800.

`InstantResidences` is also supported directly under `Values` for Diagonal
Residences (`jakob_diagonal_residences`), Terraced Houses
(`jakob_terraced_houses`), and Pescatarians (`jakob_pescatarians`). Each mod adds
this empty marker to its own Cheats Marker asset when an instant-residence cheat
is detected. The marker is intentionally absent from engine templates.

Additional built-in catalogs cover:

- Compact Build Menus and Merge Tabs: 20 `Compact…` fields plus `City` and
  `Secondary` inside construction-menu items. `CompactBuilding` is an asset
  reference; the others are presence markers. Known producer ModIDs activate
  this catalog too, because optional compatibility markers can be written
  without declaring the menu mod as a dependency.
- Auto Neighbors: `Standard/NeighborLevel`, `Standard/AdjustToNeighbors`, and
  the `FarmersUp`, `TerracedUp`, `EngineersUp`, `JornalerosUp`, and `Standards`
  scratch properties. `Standards/Standard` holds dynamically copied property
  data, so its children are explicitly marked as incomplete schema information.
- Terraced Houses: the legacy `Standard/InfluenceFarmersUp` presence marker.
- Alternative Menu: the shared population fields also activate for
  `alt-menu-jakob`, whose manifest does not declare the shared package.

The obsolete `AllowChangeDirection` flag remains an unknown-field error.

## Catalog format

Catalogs are versioned JSON, separate from the TypeScript implementation. The
built-in catalog lives at
`src/data/modFields/shared-pools-and-definitions.json`. The format is intended
to support mod-supplied declarations later; automatic discovery of catalog files
inside mods is not implemented yet.

```json
{
  "formatVersion": 1,
  "anno": 7,
  "modId": "shared-pools-and-definitions",
  "extensions": [
    {
      "property": "ConstructionCategory",
      "path": ["BuildingList"],
      "fields": [
        {
          "name": "Engineer",
          "dataType": "Integer",
          "description": "Engineer population threshold for construction-menu ordering."
        }
      ]
    }
  ]
}
```

`modId` accepts a single ID or an array of IDs sharing the same declarations;
any matching ID activates the catalog. `anno` is `7` for Anno 1800 and `8` for
Anno 117. `property` names an existing
game property. `path` walks that property's metadata fields; use an empty array
to add a field directly to the property. Vector `Item` wrappers and array
dataset keys are implicit, following the game's property metadata layout.
The example therefore declares
`Values/ConstructionCategory/BuildingList/Item/Engineer` in serialized XML.

Fields use the existing editor `FieldDefinition` format: `name`, `dataType`,
optional `description`, `children`, `dataSet`, `min`, `max`, and other field
metadata. Scalar fields may omit `children`. `Choice` with a `dataSet` reuses
the game's enum values for validation and value completion. Empty presence
markers use `String` with `allowEmpty: true`.

Extensions add missing fields. They never replace existing engine definitions
or create missing engine properties or parent paths. To explicitly declare a
new property directly under `Values`, use a top-level `properties` array:

```json
{
  "formatVersion": 1,
  "anno": 7,
  "modId": ["jakob_diagonal_residences", "jakob_terraced_houses", "jakob_pescatarians"],
  "properties": [
    { "name": "InstantResidences", "description": "Empty instant-residence cheat marker." }
  ]
}
```

Custom properties may omit `fields` for an empty marker. They are suggested
alongside a template's engine properties without producing extra-property
warnings. Text and undeclared children still produce diagnostics.

Metadata views are cached
and shared between completion, validation, and hover. Loading this catalog
adds no filesystem reads, patch execution, or XML inference while typing.

## Shared Pools and Definitions audit

Audited local package version **10.14** against the Anno 1800 metadata from the
configured RDA archives. All seven asset XML files were checked with the
production semantic validator, including the hotel-needs and effect-pools
includes. A separate pass compared every element name against the game
metadata to check for names that selector uncertainty might hide.

| XML location | Custom fields | Type |
| --- | --- | --- |
| `ConstructionCategory/BuildingList/Item` | `Farmer`, `Worker`, `Artisan`, `Engineer`, `Investor`, `Tourist`, `Scholar`, `Jornalero`, `Obrero`, `Artista`, `Shepherd`, `Elder`, `Explorer`, `Technician` | Integer population thresholds |
| `ConstructionCategory/BuildingList/Item` | `Street`, `Residence` | Empty presence markers |
| `PopulationLevel7/PopulationInputs/Item/RequiredBuildings/Item` | `Region` | Choice from the game's `Region` dataset |

These 17 names accounted for 170 unknown-field diagnostics: 78 in Old World
menus, 45 in New World menus, 23 in Enbesa menus, 17 in Arctic menus, and 7 in
hotel needs. With the catalog active, the same seven files produced no semantic
diagnostics. Effect pools needed no additional field declarations.

## Validator classes checked during the repository audit

The broader source audit covered 183 asset XML files in five repositories.
The following cases are interpreted according to loader semantics rather than
declared as additional game fields:

- A scalar field named `Asset` retains its owning property context. Actual asset
  objects still validate their headers and reject literal text.
- A single `merge` payload wrapper matching the selected node name merges into
  that node. An `add` operation or multiple payload roots do not receive this
  legacy-wrapper treatment. Wildcard targets are handled per candidate.
- `ModOp` instructions validate their payloads, and `ModOpContent` substitutions
  are allowed in scalar or structured fields. Literal siblings remain checked.

All 533 false positives identified in these classes disappeared in the rescan.
The additional custom catalogs removed 166 other diagnostics. The remaining
41 diagnostics include the obsolete flag, allowed-property warnings, deliberate
temporary GUID swapping, a dormant import-dock template, a trailer-count range,
and two `ProductList` entries missing their `List` container.
