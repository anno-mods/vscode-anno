# Mod Alignment Fields

Some mods add XML fields for other mods to select with XPath.
The plugin recognizes these fields for completion, hover help, and validation when your mod declares the relevant dependency.
An installed copy is not required.

The built-in definitions cover these Anno 1800 mods:

| Mod | Fields |
| --- | --- |
| Shared Pools and Definitions | Population thresholds and menu markers; the `Region` choice in required buildings |
| Compact Build Menus and Merge Tabs | `Compact…` markers, `CompactBuilding`, `City`, and `Secondary` |
| Auto Neighbors | `NeighborLevel`, `AdjustToNeighbors`, and population scratch properties |
| Diagonal Residences, Terraced Houses, and Pescatarians | `InstantResidences` |
| Terraced Houses | `InfluenceFarmersUp` |

Definitions also activate in known producer mods that write these compatibility fields without declaring the dependency, including Alternative Menu.

For example, Shared Pools and Definitions adds population thresholds to construction-menu entries:

```xml
<ConstructionCategory>
  <BuildingList>
    <Item>
      <Engineer>100</Engineer>
    </Item>
  </BuildingList>
</ConstructionCategory>
```

Misspelled fields and invalid values still produce diagnostics.
The obsolete `AllowChangeDirection` flag is not supported.

Adding definitions for another mod currently requires updating the plugin's built-in catalogs.
See [Catalog Development](https://github.com/anno-mods/vscode-anno/blob/main/tools/docs/mod-field-catalogs.md) for the format.
