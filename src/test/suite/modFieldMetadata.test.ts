import * as assert from 'assert';
import { withModFields } from '../../data/modFieldMetadata';
import type { AssetMetadata } from '../../data/assetMetadataModel';
import { fieldAtPath } from '../../languages/xml/assetRules';

suite('mod field metadata', () => {
  function baseline(): AssetMetadata {
    return { templates: new Map(), datasets: new Map(), properties: new Map([
      ['ConstructionCategory', { name: 'ConstructionCategory', fields: [
        { name: 'BuildingList', dataType: 'Vector', children: [{ name: 'Building', dataType: 'Asset', children: [] }] }
      ] }],
      ['PopulationLevel7', { name: 'PopulationLevel7', fields: [
        { name: 'PopulationInputs', dataType: 'Vector', children: [
          { name: 'RequiredBuildings', dataType: 'Vector', children: [{ name: 'RequiredBuilding', dataType: 'Asset', children: [] }] }
        ] }
      ] }]
    ]) };
  }
  const shared = ['shared-pools-and-definitions'];

  test('activates menu conventions for producer mods and Alternative Menu', () => {
    const base = baseline();
    for (const id of ['jakob_compact_menus', 'merge-tabs-jakob', 'jakob_terraced_houses', 'ow-commercial-jakob']) {
      const view = withModFields(base, 7, [id]);
      for (const name of ['CompactResidence', 'CompactStreet', 'CompactBuilding', 'City', 'Secondary']) {
        assert.ok(fieldAtPath(view, 'ConstructionCategory', ['BuildingList', 'Item', name]), `${id}: ${name}`);
      }
    }
    const alternative = withModFields(base, 7, ['alt-menu-jakob']);
    for (const name of ['Farmer', 'Jornalero']) {
      assert.ok(fieldAtPath(alternative, 'ConstructionCategory', ['BuildingList', 'Item', name]));
    }
  });

  test('adds neighbor scratch properties and the legacy terraced marker without allowing obsolete flags', () => {
    const base = baseline();
    base.properties.set('Standard', { name: 'Standard', fields: [] });
    const neighbors = withModFields(base, 7, ['neighbors-jakob']);
    for (const name of ['NeighborLevel', 'AdjustToNeighbors']) { assert.ok(fieldAtPath(neighbors, 'Standard', [name])); }
    for (const name of ['FarmersUp', 'TerracedUp', 'EngineersUp', 'JornalerosUp', 'Standards']) {
      assert.ok(neighbors.properties.get(name)?.modded);
    }
    const terraced = withModFields(base, 7, ['jakob_terraced_houses']);
    assert.ok(fieldAtPath(terraced, 'Standard', ['InfluenceFarmersUp']));
    assert.strictEqual(fieldAtPath(terraced, 'Standard', ['NeighborLevel']), undefined);
    for (const view of [neighbors, terraced]) { assert.strictEqual(fieldAtPath(view, 'Building', ['AllowChangeDirection']), undefined); }
  });

  test('adds the instant-residence marker only for the three residence mods in Anno 1800', () => {
    const base = baseline();
    for (const id of ['jakob_diagonal_residences', 'jakob_terraced_houses', 'jakob_pescatarians']) {
      const view = withModFields(base, 7, [id]);
      assert.strictEqual(view.properties.get('InstantResidences')?.modded, true);
      assert.deepStrictEqual(view.properties.get('InstantResidences')?.fields, []);
      assert.strictEqual(withModFields(base, 8, [id]), base);
    }
    assert.strictEqual(withModFields(base, 7, shared).properties.has('InstantResidences'), false);
    assert.strictEqual(base.properties.has('InstantResidences'), false);
    const engine = { name: 'InstantResidences', fields: [{ name: 'EngineField', dataType: 'Integer', children: [] }] };
    const updated = baseline();
    updated.properties.set(engine.name, engine);
    assert.strictEqual(withModFields(updated, 7, ['jakob_diagonal_residences']).properties.get(engine.name), engine);
  });

  test('scopes catalogs to their game and declared mod IDs', () => {
    const base = baseline();
    assert.strictEqual(withModFields(base, 7, []), base);
    assert.strictEqual(withModFields(base, 8, shared), base);
    const view = withModFields(base, 7, shared);
    assert.ok(fieldAtPath(view, 'ConstructionCategory', ['BuildingList', 'Item', 'Engineer']));
    assert.strictEqual(fieldAtPath(view, 'ConstructionCategory', ['Engineer']), undefined);
    assert.strictEqual(fieldAtPath(view, 'PopulationLevel7', ['PopulationInputs', 'Item', 'Region']), undefined);
    assert.strictEqual(fieldAtPath(base, 'ConstructionCategory', ['BuildingList', 'Item', 'Engineer']), undefined);
  });

  test('reuses views across dependency ordering and unrelated dependency changes', () => {
    const base = baseline(), view = withModFields(base, 7, shared);
    assert.strictEqual(withModFields(base, 7, ['other', ...shared, 'another']), view);
    assert.strictEqual(withModFields(base, 7, [...shared, 'other']), view);
    assert.notStrictEqual(withModFields(baseline(), 7, shared), view);
  });

  test('preserves engine fields and unrelated metadata, including newer engine definitions', () => {
    const base = baseline();
    const fields = base.properties.get('ConstructionCategory')!.fields[0].children;
    const engine = { name: 'Engineer', dataType: 'String', children: [], description: 'Engine declaration' };
    fields.push(engine);
    const view = withModFields(base, 7, shared);
    assert.strictEqual(fieldAtPath(view, 'ConstructionCategory', ['BuildingList', 'Item', 'Engineer']), engine);
    assert.strictEqual(fieldAtPath(view, 'ConstructionCategory', ['BuildingList', 'Item', 'Building']), fields[0]);
    assert.strictEqual(view.templates, base.templates);
    assert.strictEqual(view.datasets, base.datasets);
    assert.strictEqual(fields.length, 2);
  });

  test('does not invent missing engine properties or parent paths', () => {
    const base = baseline();
    base.properties.delete('PopulationLevel7');
    base.properties.get('ConstructionCategory')!.fields = [];
    const view = withModFields(base, 7, shared);
    assert.strictEqual(view.properties.has('PopulationLevel7'), false);
    assert.deepStrictEqual(view.properties.get('ConstructionCategory')!.fields, []);
  });
});
