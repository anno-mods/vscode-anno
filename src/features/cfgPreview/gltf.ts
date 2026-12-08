import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** Keep one static LOD0 mesh and its ancestor transforms, with CFG material slots.
 * This only repackages glTF buffers; no mesh converter or RDM round trip runs. */
export async function sourceGltf(source: string, cache: string, staging: string, dependency?: (filename: string) => void,
  readText?: (filename: string) => Promise<string>, part?: string): Promise<string> {
  dependency?.(source);
  const text = readText ? Buffer.from(await readText(source)) : await fs.promises.readFile(source), gltf = JSON.parse(text.toString('utf8'));
  if (!Array.isArray(gltf.meshes) || !gltf.meshes.length) { throw new Error(`No meshes in ${source}`); }
  const lod0 = (name: string) => part ? name === part + '_lod0' : /_lod0(?:\.\d+)?$/.test(name ?? '');
  const candidates = new Set<number>();
  gltf.meshes.forEach((mesh: any, i: number) => { if (lod0(mesh.name)) { candidates.add(i); } });
  (gltf.nodes ?? []).forEach((node: any) => { if (node.mesh !== undefined && lod0(node.name)) { candidates.add(node.mesh); } });
  if (candidates.size > 1 || !candidates.size && (part || gltf.meshes.length !== 1)) { throw new Error(`No unambiguous LOD0 mesh in ${source}`); }
  const selected = [...candidates][0] ?? 0, mesh = gltf.meshes[selected];
  if (!mesh?.primitives?.length) { throw new Error(`Empty LOD0 mesh in ${source}`); }

  // Match rdm4's first instantiating node, retaining its full transform chain.
  const originalNodes: any[] = gltf.nodes ?? [], parents = new Map<number, number>();
  originalNodes.forEach((node, i) => { for (const child of node.children ?? []) { parents.set(child, i); } });
  const chain: number[] = [];
  let nodeIndex: number | undefined = originalNodes.findIndex(node => node.mesh === selected);
  while (nodeIndex !== undefined && nodeIndex >= 0) {
    if (chain.includes(nodeIndex)) { throw new Error(`Cyclic glTF nodes in ${source}`); }
    chain.unshift(nodeIndex); nodeIndex = parents.get(nodeIndex);
  }
  const nodes = chain.length ? chain.map((index, i) => {
    const node: any = {};
    for (const key of ['name', 'matrix', 'translation', 'rotation', 'scale']) {
      if (originalNodes[index][key] !== undefined) { node[key] = originalNodes[index][key]; }
    }
    if (i + 1 < chain.length) { node.children = [i + 1]; } else { node.mesh = 0; }
    return node;
  }) : [{ mesh: 0 }];

  const accessors: any[] = [], views: any[] = [], accessorMap = new Map<number, number>(), viewMap = new Map<number, number>();
  const bufferIndices = new Set<number>();
  function keepView(index: number): number {
    if (viewMap.has(index)) { return viewMap.get(index)!; }
    const view = gltf.bufferViews?.[index];
    if (!view || view.extensions) { throw new Error(`Unsupported glTF buffer view in ${source}`); }
    bufferIndices.add(view.buffer);
    const mapped = views.length; viewMap.set(index, mapped); views.push({ ...view }); return mapped;
  }
  function keepAccessor(index: number): number {
    if (accessorMap.has(index)) { return accessorMap.get(index)!; }
    if (!gltf.accessors?.[index]) { throw new Error(`Missing glTF accessor in ${source}`); }
    const accessor = JSON.parse(JSON.stringify(gltf.accessors[index]));
    if (accessor.bufferView !== undefined) { accessor.bufferView = keepView(accessor.bufferView); }
    if (accessor.sparse) {
      accessor.sparse.indices.bufferView = keepView(accessor.sparse.indices.bufferView);
      accessor.sparse.values.bufferView = keepView(accessor.sparse.values.bufferView);
    }
    const mapped = accessors.length; accessorMap.set(index, mapped); accessors.push(accessor); return mapped;
  }
  const primitives = mesh.primitives.map((primitive: any, slot: number) => {
    if (primitive.extensions) { throw new Error(`Unsupported compressed glTF primitive in ${source}`); }
    const attributes: Record<string, number> = {};
    for (const [name, accessor] of Object.entries(primitive.attributes ?? {})) {
      if (['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0'].includes(name)) { attributes[name] = keepAccessor(accessor as number); }
    }
    if (attributes.POSITION === undefined) { throw new Error(`Missing glTF positions in ${source}`); }
    return { attributes, material: slot, ...(primitive.indices !== undefined ? { indices: keepAccessor(primitive.indices) } : {}),
      ...(primitive.mode !== undefined ? { mode: primitive.mode } : {}) };
  });

  const buffers = new Map<number, Buffer>(), digest = createHash('sha256').update('cfg-source-gltf-v2').update(String(selected)).update(text);
  for (const index of bufferIndices) {
    const uri = gltf.buffers?.[index]?.uri;
    if (typeof uri !== 'string') { throw new Error(`Missing glTF buffer URI in ${source}`); }
    let content: Buffer;
    if (uri.startsWith('data:')) {
      const comma = uri.indexOf(',');
      if (comma < 0) { throw new Error('Invalid glTF buffer data URI'); }
      content = uri.slice(0, comma).endsWith(';base64') ? Buffer.from(uri.slice(comma + 1), 'base64')
        : Buffer.from(decodeURIComponent(uri.slice(comma + 1)));
    } else {
      const relative = decodeURIComponent(uri).replace(/\\/g, '/');
      if (!relative || path.isAbsolute(relative) || relative.split('/').includes('..') || relative.includes(':') || relative.includes('\0')) {
        throw new Error('Unsupported glTF buffer path');
      }
      const filename = path.join(path.dirname(source), relative); dependency?.(filename);
      content = await fs.promises.readFile(filename);
    }
    buffers.set(index, content); digest.update(String(index)).update(content);
  }
  const key = digest.digest('hex'), destination = path.join(cache, key + '.glb');
  try {
    if ((await fs.promises.stat(destination)).size > 0) {
      const now = new Date(); await fs.promises.utimes(destination, now, now); return destination;
    }
  } catch { /* Repackage changed source geometry. */ }

  const chunks: Buffer[] = []; let length = 0;
  for (const view of views) {
    const content = buffers.get(view.buffer)!, start = view.byteOffset ?? 0, size = view.byteLength;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size < 0 || start + size > content.length) {
      throw new Error(`glTF buffer view outside source data: ${source}`);
    }
    const padding = (4 - length % 4) % 4;
    if (padding) { chunks.push(Buffer.alloc(padding)); length += padding; }
    chunks.push(content.subarray(start, start + size));
    view.buffer = 0; view.byteOffset = length; length += size;
  }
  const document = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes: [{ primitives }],
    materials: primitives.map(() => ({})), accessors, bufferViews: views, buffers: [{ byteLength: length }],
    ...((gltf.extensionsUsed ?? []).includes('KHR_mesh_quantization') ? { extensionsUsed: ['KHR_mesh_quantization'] } : {}) };
  const json = Buffer.from(JSON.stringify(document)), jsonSize = Math.ceil(json.length / 4) * 4;
  const binSize = Math.ceil(length / 4) * 4, output = Buffer.alloc(12 + 8 + jsonSize + 8 + binSize);
  output.writeUInt32LE(0x46546c67, 0); output.writeUInt32LE(2, 4); output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(jsonSize, 12); output.writeUInt32LE(0x4e4f534a, 16); output.fill(0x20, 20, 20 + jsonSize); json.copy(output, 20);
  output.writeUInt32LE(binSize, 20 + jsonSize); output.writeUInt32LE(0x004e4942, 24 + jsonSize);
  Buffer.concat(chunks).copy(output, 28 + jsonSize);
  const temporary = path.join(staging, key + '.glb');
  await fs.promises.writeFile(temporary, output); await fs.promises.rename(temporary, destination);
  return destination;
}
