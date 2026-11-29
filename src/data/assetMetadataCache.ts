import * as fs from 'fs';
import * as path from 'path';
import { AssetMetadata, deserializeMetadata, serializeMetadata } from './assetMetadataModel';

// Bump when normalization changes; game-source revisions are checked separately.
export const metadataCacheVersion = 4;

function strings(value: unknown): value is string[] { return Array.isArray(value) && value.every(item => typeof item === 'string'); }

function validField(value: any, depth = 0): boolean {
  if (!value || depth > 100 || typeof value.name !== 'string' || typeof value.dataType !== 'string'
    || !Array.isArray(value.children) || !value.children.every((child: unknown) => validField(child, depth + 1))) { return false; }
  for (const key of ['dataSet', 'innerDataSet', 'variableType', 'description', 'neededProperty', 'defaultValue']) {
    if (value[key] !== undefined && typeof value[key] !== 'string') { return false; }
  }
  for (const key of ['allowedTemplates', 'allowedProperties']) {
    if (value[key] !== undefined && !strings(value[key])) { return false; }
  }
  for (const key of ['min', 'max']) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) { return false; }
  }
  return (value.allowEmpty === undefined || typeof value.allowEmpty === 'boolean')
    && (value.childrenComplete === undefined || typeof value.childrenComplete === 'boolean');
}

function validEntries(value: unknown, validate: (value: any) => boolean): boolean {
  return Array.isArray(value) && value.every(entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && validate(entry[1]));
}

export function validMetadata(value: any): boolean {
  return !!value && validEntries(value.templates, template => !!template && typeof template.name === 'string' && strings(template.properties))
    && validEntries(value.properties, property => !!property && typeof property.name === 'string'
      && Array.isArray(property.fields) && property.fields.every((field: unknown) => validField(field)))
    && validEntries(value.datasets, strings);
}

export async function loadMetadataCache(filename: string, signature: string, load: () => Promise<AssetMetadata>): Promise<AssetMetadata> {
  try {
    const cached = JSON.parse(await fs.promises.readFile(filename, 'utf8'));
    if (cached.formatVersion === metadataCacheVersion && cached.signature === signature
      && validMetadata(cached.metadata)) {
      const result = deserializeMetadata(cached.metadata);
      if (result.templates.size && result.properties.size) { return result; }
    }
  } catch { /* Missing, corrupt or obsolete caches are rebuilt from the game. */ }

  const metadata = await load();
  const staging = `${filename}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(filename), { recursive: true });
    await fs.promises.writeFile(staging, JSON.stringify({ formatVersion: metadataCacheVersion, signature, metadata: serializeMetadata(metadata) }));
    await fs.promises.rename(staging, filename);
  } catch {
    // Read-only/full cache storage must not prevent completion from working.
  } finally {
    await fs.promises.unlink(staging).catch(() => {});
  }
  return metadata;
}
