import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { XmlDocument, XmlElement } from 'xmldoc';
import { sourceGltf } from './gltf';
import { loadCfgInfo, loadCfgSource } from './source';
import { constructionOutlines } from './ground';
import { resolveTool, runTool } from '../../tools/runtime';
import { readSessionFile } from '../../tools/annomodSession';

export interface PreviewMaterial { texture?: string; color: number[]; alphaTest: boolean; opacity?: number; }
export interface PreviewNode {
  id: string; name: string; gray?: boolean; position: number[]; rotation: number[]; scale: number[];
  mesh?: string; materials?: PreviewMaterial[]; children: PreviewNode[];
  foliage?: boolean; decal?: { extents: number[]; texCoords: number[] };
}
export interface PreviewScene { root: PreviewNode; warnings: string[]; meshCount: number; construction?: number[][][]; }
export type PreviewUpdate = { type: 'main'; scene: PreviewScene; propsPending: boolean }
  | { type: 'materials'; nodeId: string; materials: PreviewMaterial[]; warnings: string[] }
  | { type: 'outline'; polygons: number[][][]; warnings: string[] }
  | { type: 'prop'; parentId: string; node?: PreviewNode; meshCount: number; warnings: string[] }
  | { type: 'complete'; meshCount: number; warnings: string[] };
export interface PreviewOptions {
  roots: string[]; gamePath?: string; external: string; cache: string;
  dependency?: (filename: string) => void; log?: (message: string) => void;
  readText?: (filename: string) => Promise<string>;
}
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const children = (node: XmlElement, name: string) => node.childNamed(name)?.childrenNamed('Config') ?? [];
const value = (node: XmlElement, name: string) => node.childNamed(name)?.val.trim();
const number = (node: XmlElement, name: string, fallback: number) => {
  const text = value(node, name), result = text ? Number(text) : NaN;
  return Number.isFinite(result) ? result : fallback;
};
export function gamePath(relative: string): string {
  const normalized = relative.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes(':') || normalized.includes('\0') || normalized.split('/').includes('..')) {
    throw new Error(`Invalid game-relative path: ${relative}`);
  }
  return normalized;
}
export function texturePaths(relative: string): string[] {
  relative = gamePath(relative);
  return /\.psd$/i.test(relative) ? [relative.replace(/\.psd$/i, '.png'), relative.replace(/\.psd$/i, '_0.dds'), relative.replace(/\.psd$/i, '.dds')] : [relative];
}
/** Game PRPs use anonymous </> closing tags; leave comments and CDATA untouched. */
export function expandClosingTags(xml: string): string {
  const stack: string[] = [];
  return xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^>"']|"[^"]*"|'[^']*')*>/g, tag => {
    if (tag.startsWith('<!') || tag.startsWith('<?')) { return tag; }
    if (tag === '</>') {
      const name = stack.pop();
      if (!name) { throw new Error('Unmatched anonymous closing tag'); }
      return `</${name}>`;
    }
    if (tag.startsWith('</')) { stack.pop(); }
    else if (!tag.endsWith('/>')) {
      const name = /^<([^\s/>]+)/.exec(tag)?.[1];
      if (name) { stack.push(name); }
    }
    return tag;
  });
}
function transform(node: XmlElement, name: string, mirror = true): Omit<PreviewNode, 'id'> {
  const t = children(node, 'Transformer').find(c => value(c, 'ConfigType') === 'ORIENTATION_TRANSFORM') ?? node;
  const scale = number(t, 'Scale', 1);
  // Anno mirrors model space along X (also the Blender add-on's default).
  // S * R(q) * S reflects quaternion Y/Z, while leaving scale unchanged.
  return { name, position: ['x', 'y', 'z'].map(a => number(t, `Position.${a}`, 0) * (mirror && a === 'x' ? -1 : 1) || 0),
    rotation: ['x', 'y', 'z', 'w'].map(a => number(t, `Rotation.${a}`, a === 'w' ? 1 : 0) * (mirror && (a === 'y' || a === 'z') ? -1 : 1) || 0),
    scale: ['x', 'y', 'z'].map(a => number(t, `Scale.${a}`, scale)), children: [] };
}

/** Produce disposable geometry and diffuse images without writing to mod/game folders. */
export async function* previewUpdates(filename: string, options: PreviewOptions, xml?: string): AsyncGenerator<PreviewUpdate> {
  await fs.promises.mkdir(options.cache, { recursive: true });
  const staging = await fs.promises.mkdtemp(path.join(options.cache, '.stage-'));
  const warnings = new Set<string>(), reads = new Map<string, Promise<Buffer | undefined>>();
  const meshes = new Map<string, Promise<string>>(), textures = new Map<string, Promise<string | undefined>>();
  const sourceDirectories = new Map<string, Promise<string[]>>();
  const materialJobs: { node: PreviewNode; materials: XmlElement[] }[] = [];
  let meshCount = 0, nextId = 0;
  const deferred: { ref: XmlElement; parent: PreviewNode; ancestors: Set<string> }[] = [];
  const sceneNode = (node: XmlElement, name: string): PreviewNode => ({ id: String(++nextId), ...transform(node, name) });
  const dependency = (file: string) => { options.dependency?.(path.resolve(file)); return file; };
  const readText = (file: string) => options.readText?.(dependency(file)) ?? fs.promises.readFile(dependency(file), 'utf8');
  const toolRevision = (tool: 'rdm' | 'texconv') => {
    const command = resolveTool(options.external, tool), stat = fs.statSync(command.file);
    return [command.file, stat.size, stat.mtimeMs];
  };
  async function local(relative: string): Promise<string | undefined> {
    for (const root of options.roots) {
      const file = dependency(path.join(root, gamePath(relative)));
      try { if ((await fs.promises.stat(file)).isFile()) { return file; } } catch { /* Try next source. */ }
    }
    return undefined;
  }
  async function read(relative: string): Promise<Buffer | undefined> {
    relative = gamePath(relative);
    let pending = reads.get(relative);
    if (!pending) {
      pending = (async () => {
        const file = await local(relative);
        if (file) { return /\.(cfg|prp)$/i.test(file) ? Buffer.from(await readText(file)) : fs.promises.readFile(file); }
        return readGame(relative);
      })();
      reads.set(relative, pending);
    }
    return pending;
  }
  async function readGame(relative: string): Promise<Buffer | undefined> {
    relative = gamePath(relative);
    if (!options.gamePath) { return undefined; }
    try { return await fs.promises.readFile(dependency(path.join(options.gamePath, relative))); }
    catch (error: any) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) { throw error; } }
    return readSessionFile(options.external, options.gamePath, relative, options.log ? timing => {
      options.log!(`CFG archive ${relative}: client ${timing.clientMs.toFixed(1)} ms, server ${JSON.stringify(timing.server ?? 'unavailable')}`);
    } : undefined);
  }
  async function cached(data: Buffer, suffix: string, revision: unknown, create: (input: string, output: string) => Promise<void>): Promise<string> {
    const key = hash(Buffer.concat([Buffer.from(JSON.stringify(revision)), data]));
    const destination = path.join(options.cache, key + suffix);
    try { if ((await fs.promises.stat(destination)).size > 0) { const now = new Date(); await fs.promises.utimes(destination, now, now); return destination; } } catch { /* Cache miss. */ }
    const folder = path.join(staging, randomBytes(8).toString('hex'));
    await fs.promises.mkdir(folder);
    const input = path.join(folder, 'input' + (suffix === '.png' ? '.dds' : '.rdm'));
    const output = path.join(folder, 'output' + suffix);
    await fs.promises.writeFile(input, data);
    const started = Date.now(); await create(input, output);
    options.log?.(`CFG conversion ${suffix}: ${Date.now() - started} ms`);
    await fs.promises.rename(output, destination);
    return destination;
  }
  async function texture(relative: string): Promise<string | undefined> {
    if (!textures.has(relative)) {
      textures.set(relative, (async () => {
        const candidates = texturePaths(relative);
        const png = gamePath(relative).replace(/\.psd$/i, '.png').replace(/(?:_[0-4])?\.dds$/i, '.png');
        const authored = /\.png$/i.test(png) ? [png, ...(path.posix.basename(path.posix.dirname(png)) === 'maps'
          ? [path.posix.join(path.posix.dirname(path.posix.dirname(png)), path.posix.basename(png))] : [])] : [];
        let override: string | undefined;
        for (const root of options.roots) {
          for (const candidate of [...new Set([...authored, ...candidates])]) {
            try { if ((await fs.promises.stat(dependency(path.join(root, candidate)))).isFile()) { override = path.join(root, candidate); break; } } catch { /* Try next variant. */ }
          }
          if (override) { break; }
        }
        for (const candidate of override ? [override] : candidates) {
          const bytes = override ? await fs.promises.readFile(override) : await read(candidate);
          if (!bytes) { continue; }
          if (/\.png$/i.test(candidate)) {
            const output = path.join(options.cache, hash(bytes) + '.png');
            await fs.promises.writeFile(output, bytes);
            return output;
          }
          if (/\.dds$/i.test(candidate)) {
            const width = bytes.length >= 20 ? bytes.readUInt32LE(16) : 0, height = bytes.length >= 20 ? bytes.readUInt32LE(12) : 0;
            const ratio = Math.min(1, 1024 / Math.max(width, height));
            const resize = ratio < 1 ? ['-w', String(Math.max(1, Math.round(width * ratio))), '-h', String(Math.max(1, Math.round(height * ratio)))] : [];
            return cached(bytes, '.png', [toolRevision('texconv'), 'diffuse-1024'], async (input, output) => {
              await runTool(options.external, 'texconv', ['-y', '-ft', 'png', '-f', 'R8G8B8A8_UNORM', ...resize, '-o', path.dirname(output),
                ...(process.platform === 'win32' ? [] : ['--']), input]);
              await fs.promises.rename(path.join(path.dirname(output), 'input.png'), output);
            });
          }
        }
        warnings.add(`Missing diffuse texture: ${relative}`);
        return undefined;
      })().catch(error => { warnings.add(`Texture ${relative}: ${error.message}`); return undefined; }));
    }
    return textures.get(relative)!;
  }
  async function mesh(relative: string): Promise<string> {
    relative = gamePath(relative);
    if (!meshes.has(relative)) {
      meshes.set(relative, (async () => {
        let source: string | undefined, existing: string | undefined, part: string | undefined;
        const directory = path.posix.dirname(relative);
        const stem = path.posix.basename(relative).replace(/_lod0\.rdm$/i, '').replace(/\.(rdm|gltf)$/i, '');
        const candidates = /\.gltf$/i.test(relative) ? [relative] : [
          path.posix.join(directory, stem + '.gltf'), path.posix.join(path.posix.dirname(directory), stem + '.gltf')
        ];
        // Respect mod precedence: authored source wins over the built RDM in
        // the same root, but a dependency's source cannot override this mod.
        for (const root of [...options.roots, ...(options.gamePath ? [options.gamePath] : [])]) {
          for (const candidate of candidates) {
            const file = dependency(path.join(root, candidate));
            try { if ((await fs.promises.stat(file)).isFile()) { source = file; break; } } catch { /* Try the next source. */ }
          }
          if (source) { break; }
          // The builder exports named parts as <glTF basename><part>_lod0.rdm.
          // For example hotel.gltf / _main_lod0 becomes hotel_main_lod0.rdm.
          for (const dir of [...new Set([directory, path.posix.dirname(directory)])]) {
            const folder = dependency(path.join(root, dir));
            if (!sourceDirectories.has(folder)) {
              sourceDirectories.set(folder, fs.promises.readdir(folder).catch(() => []));
            }
            const matches: { file: string; part: string }[] = [];
            for (const name of await sourceDirectories.get(folder)!) {
              const basename = name.replace(/\.gltf$/i, '');
              if (!/\.gltf$/i.test(name) || !stem.startsWith(basename) || stem === basename) { continue; }
              const file = path.join(folder, name), suffix = stem.slice(basename.length);
              const gltf = JSON.parse(await readText(file));
              if ([...(gltf.meshes ?? []), ...(gltf.nodes ?? [])].some(n => n.name === suffix + '_lod0')) {
                matches.push({ file, part: suffix });
              }
            }
            if (matches.length > 1) { throw new Error(`Ambiguous source glTF for ${relative}`); }
            if (matches.length) { source = matches[0].file; part = matches[0].part; break; }
          }
          if (source) { break; }
          const file = dependency(path.join(root, relative));
          try { if ((await fs.promises.stat(file)).isFile()) { existing = file; break; } } catch { /* Try the next root. */ }
        }
        if (source) {
          const started = Date.now(), result = await sourceGltf(source, options.cache, staging, options.dependency, options.readText, part);
          options.log?.(`CFG glTF ${path.basename(source)}: ${Date.now() - started} ms`); return result;
        }
        const bytes = existing ? await fs.promises.readFile(existing) : await read(relative);
        if (!bytes) { throw new Error(`Missing mesh: ${relative}`); }
        return cached(bytes, '.glb', toolRevision('rdm'), async (input, output) => {
          await runTool(options.external, 'rdm', ['-i', input, '-o', output]);
        });
      })());
    }
    return meshes.get(relative)!;
  }
  function materialSpec(material: XmlElement): PreviewMaterial {
    return { color: ['r', 'g', 'b'].map(c => number(material, `cDiffuseColor.${c}`, 1)),
      alphaTest: value(material, 'ALPHA_TEST_ENABLED') === '1', opacity: number(material, 'cOpacity', 1) };
  }
  async function config(content: string, name: string, ancestors: Set<string>, gray: boolean): Promise<PreviewNode> {
    const document = new XmlDocument(expandClosingTags(content)), root = sceneNode(document, name);
    const models = document.name === 'Prop' ? [document] : children(document, 'Models');
    for (const model of models) {
      const relative = value(model, 'FileName') ?? value(model, 'MeshFileName');
      if (!relative) { continue; }
      try {
        const node = sceneNode(model, value(model, 'Name') || relative);
        node.gray = gray;
        node.mesh = await mesh(relative);
        const materials = document.name === 'Prop' ? model.childNamed('Materials')?.childrenNamed('Material') ?? [] : children(model, 'Materials');
        node.foliage = gray && /(?:^|[/\\])(?:vegetation|foliage|grass|trees?|bush(?:es)?|shrubs?|flowers?|plants?)(?:[0-9_/\\.-]|$)/i.test(
          [relative, name, ...materials.map(m => value(m, 'cModelDiffTex') ?? '')].join('/'));
        node.materials = gray ? [] : materials.map(materialSpec);
        if (!gray) { materialJobs.push({ node, materials }); }
        root.children.push(node); meshCount++;
      } catch (error: any) { warnings.add(error.message); }
    }
    if (!gray) {
      for (const decal of children(document, 'Decals')) {
        if (value(decal, 'Type') && value(decal, 'Type') !== 'Terrain') { continue; }
        const extents = ['x', 'z'].map(a => number(decal, `Extents.${a}`, 0));
        if (extents.some(e => e <= 0)) { continue; }
        const node = { id: String(++nextId), ...transform(decal, 'Ground decal', false) };
        node.position[1] = 0.002 + root.children.filter(n => n.decal).length * 0.0002;
        node.decal = { extents, texCoords: ['x', 'y', 'z', 'w'].map((a, i) => number(decal, `TexCoords.${a}`, i < 2 ? 0 : 1)) };
        const materials = children(decal, 'Materials').slice(0, 1);
        node.materials = materials.map(materialSpec); root.children.push(node);
        materialJobs.push({ node, materials });
      }
    }
    const refs = [...children(document, 'Files'), ...children(document, 'PropContainers').flatMap(container => children(container, 'Props'))];
    for (const ref of refs) { deferred.push({ ref, parent: root, ancestors }); }
    return root;
  }
  try {
    const sourceOptions = { readGame: options.gamePath ? readGame : undefined, readLocal: readText, warn: (message: string) => warnings.add(message) };
    dependency(filename);
    const content = await loadCfgSource(filename, xml, sourceOptions);
    const root = await config(content, path.basename(filename), new Set(), false);
    if (!meshCount && !deferred.length) { throw new Error(`No meshes could be loaded. ${[...warnings].join('\n')}`); }
    const scene: PreviewScene = { root, warnings: [...warnings], meshCount };
    yield { type: 'main', scene, propsPending: deferred.length > 0 };
    // Both IFO reads and diffuse conversion happen only after the first paint.
    try {
      const ifo = await loadCfgInfo(filename, xml, sourceOptions);
      if (ifo) { scene.construction = constructionOutlines(expandClosingTags(ifo)); }
      yield { type: 'outline', polygons: scene.construction ?? [], warnings: [...warnings] };
    } catch (error: any) { warnings.add(`Construction area: ${error.message}`); }
    for (const job of materialJobs) {
      job.node.materials = await Promise.all(job.materials.map(async material => {
        const diffuse = value(material, 'cModelDiffTex');
        return { ...materialSpec(material), texture: diffuse && value(material, 'DIFFUSE_ENABLED') !== '0' ? await texture(diffuse) : undefined };
      }));
      yield { type: 'materials', nodeId: job.node.id, materials: job.node.materials, warnings: [...warnings] };
    }
    // The consumer resumes the iterator after displaying the main scene. No prop
    // definition, mesh, or texture is read before that first yield.
    for (let index = 0; index < deferred.length; index++) {
      const { ref, parent, ancestors } = deferred[index];
      const relative = value(ref, 'FileName');
      if (!relative) { continue; }
      let node: PreviewNode | undefined;
      try {
        const normalized = gamePath(relative);
        if (ancestors.has(normalized) || ancestors.size >= 8) { throw new Error(`Recursive CFG reference: ${relative}`); }
        const bytes = await read(normalized);
        if (!bytes) { throw new Error(`Missing prop: ${relative}`); }
        node = sceneNode(ref, value(ref, 'Name') || relative);
        node.children.push(await config(bytes.toString('utf8'), normalized, new Set([...ancestors, normalized]), true));
        parent.children.push(node);
      } catch (error: any) { warnings.add(`${relative}: ${error.message}`); node = undefined; }
      yield { type: 'prop', parentId: parent.id, node, meshCount, warnings: [...warnings] };
    }
    if (!meshCount) { throw new Error(`No meshes could be loaded. ${[...warnings].join('\n')}`); }
    yield { type: 'complete', meshCount, warnings: [...warnings] };
  } finally { await fs.promises.rm(staging, { recursive: true, force: true }); }
}

/** Collect the progressive scene for command-line callers and fixture checks. */
export async function buildPreview(filename: string, options: PreviewOptions, xml?: string): Promise<PreviewScene> {
  let scene: PreviewScene | undefined;
  for await (const update of previewUpdates(filename, options, xml)) {
    if (update.type === 'main') { scene = update.scene; }
    else if (scene) {
      if ('meshCount' in update) { scene.meshCount = update.meshCount; }
      scene.warnings = update.warnings;
    }
  }
  if (!scene) { throw new Error('No preview scene was prepared'); }
  return scene;
}
