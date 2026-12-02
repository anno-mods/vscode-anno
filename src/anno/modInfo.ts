import * as path from 'path';
import * as fs from 'fs';
import * as jsonc from 'jsonc-parser';
import { URL } from 'url';

import * as anno from '../anno';
import * as utils from '../utils';
import { Version } from '../utils/version';

const MODINFO_JSON = 'modinfo.json';
const MODINFO_JSONC = 'modinfo.jsonc';

export function isModinfoFile(filePath: string) {
  const basename = path.basename(filePath).toLowerCase();
  return basename === MODINFO_JSONC || basename === MODINFO_JSON;
}

export class ModInfoCache {
  private static cached_: ModInfo | undefined;
  private static cachedFilePath_: string | undefined;
  private static cachedRequireModinfoFile_: boolean | undefined;

  static clear() {
    this.cachedFilePath_ = undefined;
    this.cachedRequireModinfoFile_ = undefined;
    this.cached_ = undefined;
  }

  static read(filePath: string, requireModinfoFile: boolean = false) : ModInfo | undefined {
    if (this.cachedFilePath_ === filePath && this.cachedRequireModinfoFile_ === requireModinfoFile) {
      return this.cached_;
    }

    this.cached_ = ModInfo.read(filePath, requireModinfoFile);
    this.cachedFilePath_ = filePath;
    this.cachedRequireModinfoFile_ = requireModinfoFile;
    return this.cached_;
  }
}

export class ModInfo {
  private modInfo_: any;

  readonly id: string;
  readonly version: Version;
  readonly path: string;
  readonly game: anno.GameVersion;
  readonly filename: string | undefined;
  readonly isValid: boolean;

  /** filePath: modinfo.json or folder containing one */
  static readVersion(filePath: string) : anno.GameVersion {
    return this.read(filePath)?.game || anno.GameVersion.Auto;
  }

  /** filePath: modinfo.json or folder containing one
   * @param requireModinfoFile return `undefined` if there's no modinfo.json
   */
  static read(filePath: string, requireModinfoFile: boolean = false) : ModInfo | undefined {
    let modPath: string | undefined;
    let id: string | undefined;
    let modInfo: any;
    let game: anno.GameVersion = anno.GameVersion.Anno7;
    let isValid = false;

    let fstat: fs.Stats;
    try {
      fstat = fs.statSync(filePath);
    }
    catch {
      return undefined;
    }
    var modinfoPath: string | undefined;

    if (fstat.isFile() && anno.isModinfoFile(filePath)) {
      modinfoPath = filePath;
      modPath = path.dirname(filePath);
    }
    else if (fstat.isDirectory()) {
      modinfoPath = path.join(filePath, MODINFO_JSONC);

      if (!fs.existsSync(modinfoPath)) {
        modinfoPath = path.join(filePath, MODINFO_JSON);

        if (requireModinfoFile && !fs.existsSync(modinfoPath)) {
          return undefined;
        }
      }

      modPath = filePath;
    }
    else {
      return undefined;
    }

    try {
      const errors: jsonc.ParseError[] = [];
      modInfo = jsonc.parse(fs.readFileSync(modinfoPath, 'utf8'), errors, { allowTrailingComma: true });
      isValid = errors.length === 0 && modInfo !== null && typeof modInfo === 'object' && !Array.isArray(modInfo);
      id = modInfo?.ModID;
      if (modInfo && modInfo.Anno === undefined && fs.existsSync(path.join(modPath, "data/base/config"))) {
        // try to detect Anno8 if the file is valid but doesn't contain a version yet
        game = anno.GameVersion.Anno8;
      }
      else {
        game = Number(modInfo?.Anno) === 5 ? anno.GameVersion.Anno5
          : Number(modInfo?.Anno) === 8 ? anno.GameVersion.Anno8 : anno.GameVersion.Anno7;
      }
    }
    catch {
      // silently ignore, even in strict mode
    }

    if (!id || id === "") {
      id = path.basename(modPath);
    }

    const filename = fs.existsSync(modinfoPath) ? path.basename(modinfoPath) : undefined;
    return new ModInfo(id, modPath, modInfo, game, filename, isValid);
  }

  private constructor(id: string, path: string, modInfo: any, game: anno.GameVersion, filename: string | undefined, isValid: boolean) {
    this.id = id;
    this.path = path;
    this.modInfo_ = modInfo;
    this.game = game;
    this.filename = filename;
    this.isValid = isValid;

    this.version = new Version(this.modInfo_?.Version);
    this.normalizeDependencyBundles();
  }

  private normalizeDependencyBundles() {
    const dependencies = this.game === anno.GameVersion.Anno8
      ? this.modInfo_?.Dependencies?.Require
      : this.modInfo_?.ModDependencies;
    if (!Array.isArray(dependencies)) {
      return;
    }

    const bundles = new Set(this.getBundledDependencies());
    let changed = false;
    for (let i = 0; i < dependencies.length; i++) {
      const dependency = dependencies[i];
      if (typeof dependency !== 'string') {
        continue;
      }
      const isUrl = /^https?:\/\//i.test(dependency);
      if (!isUrl && !dependency.startsWith('.')) {
        continue;
      }

      bundles.add(dependency);
      const sourcePath = isUrl ? new URL(dependency).pathname : dependency.replace(/\\/g, '/');
      dependencies[i] = path.posix.basename(sourcePath).replace(/\.zip$/i, '');
      changed = true;
    }
    if (changed) {
      this.modInfo_.Development ??= {};
      this.modInfo_.Development.Bundle = [...bundles];
    }
  }

  public getAllDependencies(): string[] {
    if (!this.modInfo_) {
      return [];
    }
    else if (this.game === anno.GameVersion.Anno8) {
      let deps = new Set([
        ...utils.ensureArray(this.modInfo_.Dependencies?.Require),
        ...utils.ensureArray(this.modInfo_.Development?.Dependencies ?? this.modInfo_?.OptionalDependencies),
        ...utils.ensureArray(this.modInfo_.Dependencies?.LoadAfter)]);

      // remove duplicates
      return [...deps];
    }
    else {
      let deps = new Set([
        ...utils.ensureArray(this.modInfo_.ModDependencies),
        ...utils.ensureArray(this.modInfo_.Development?.Dependencies ?? this.modInfo_?.OptionalDependencies),
        ...utils.ensureArray(this.modInfo_.LoadAfterIds)]);

      // remove duplicates
      return [...deps];
    }
  }

  public getRequiredLoadAfter(): string[] {
    if (!this.modInfo_) {
      return [];
    }
    else if (this.game === anno.GameVersion.Anno8) {
      const dependencies: string[] = this.modInfo_.Dependencies?.Require ?? [];
      const loadAfterIds: string[] = this.modInfo_.Dependencies?.LoadAfter ?? [];

      return dependencies.filter(dep => loadAfterIds.includes(dep));
    }
    else {
      const dependencies: string[] = this.modInfo_.ModDependencies ?? [];
      const loadAfterIds: string[] = this.modInfo_.LoadAfterIds ?? [];

      return dependencies.filter(dep => loadAfterIds.includes(dep));
    }
  }

  public getDeploymentPath(): string {
    return this.modInfo_?.Development?.DeployPath ?? this.modInfo_?.out ?? '${annoMods}/${modName}';
  }

  public getBundledDependencies(): string[] {
    const bundles = this.modInfo_?.Development?.Bundle ?? this.modInfo_?.bundle ?? [];
    return Array.isArray(bundles) ? bundles : Object.values(bundles);
  }

  public getModName() {
    if (!this.modInfo_?.ModName?.English) {
      return path.basename(this.path);
    }
    return `[${this.modInfo_?.Category?.English}] ${this.modInfo_?.ModName?.English}`;
  }

  public getJson(): any {
    return this.modInfo_;
  }

  /**
   * @param mustHaveModinfo return `undefined` if there's no modinfo.{json,jsonc}
   * @return: Full path to modinfo.{json,jsonc}, or the mod folder as a fallback. */
  public getModinfoPath(mustHaveModinfo: boolean = false): string | undefined {
    if (this.filename === undefined) {
      return mustHaveModinfo ? undefined : this.path;
    }
    return path.join(this.path, this.filename);
  }
}
