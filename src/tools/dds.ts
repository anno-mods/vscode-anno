import * as fs from 'fs';
import * as path from 'path';
import { runToolSync } from './runtime';

import * as logger from '../utils/logger';

export enum TextureFormat {
  unknown = 0,
  bc1Unorm = 71,
  bc7Unorm = 98
}

let _externalPath: string | undefined;
export function init(externalPath: string) {
  _externalPath = externalPath;
}

export function convertToTexture(sourceFile: string, targetFolder: string, format?: TextureFormat, lods?: number) {
  if (!_externalPath) {
    return false;
  }
  try {
    const stdout = runToolSync(_externalPath, 'annotex', [
        sourceFile,
        `-f=${format?(format===TextureFormat.bc7Unorm?'diff':'mask'):'auto'}`,
        `-l=${lods||0}`
      ], { cwd: targetFolder, stdio: 'pipe' }).toString();

    let expectedBasename = path.basename(sourceFile, '.png') + '.dds';
    if (sourceFile.endsWith('_rga.png')) {
      expectedBasename = path.basename(sourceFile, '_rga.png') + '_norm.dds';
    }
    else if (sourceFile.endsWith('_r_a.png')) {
      expectedBasename = path.basename(sourceFile, '_r_a.png') + '_metal.dds';
    }
    else if (sourceFile.endsWith('_r_a+b.png')) {
      expectedBasename = path.basename(sourceFile, '_r_a+b.png') + '_metal.dds';
    }

    // ignore stdout
    if (!lods && !fs.existsSync(path.join(targetFolder, expectedBasename)) ||
      lods && lods > 0 && !fs.existsSync(path.join(targetFolder, path.basename(expectedBasename, '.dds') + '_0.dds'))) {
      logger.error(`annotex failed to convert ${sourceFile} due to mysterious reasons.`);
      return false;
    }
    return stdout.split('\n').map(e => e.trim()).filter(e => e.startsWith('<= '))
      .map(e => e.replace(/^<= (?:LOD \d+: )?/, ''));
  }
  catch (exception: any) {
    logger.error(exception.message);
    return false;
  }
}

export function convertToImage(sourceFile: string, targetFolder: string) {
  if (!_externalPath) {
    return false;
  }
  try {
    runToolSync(_externalPath, 'texconv', [
      // libpng needs an explicit RGBA output format for inputs such as BC5/RG8.
      '-y', '-ft', 'png', '-f', 'R8G8B8A8_UNORM', '-o', targetFolder,
      ...(process.platform === 'win32' ? [] : ['--']), sourceFile
    ], { stdio: 'pipe' });
    return fs.existsSync(path.join(targetFolder, path.parse(sourceFile).name + '.png'));
  }
  catch (exception: any) {
    logger.error(exception.message);
    return false;
  }
}
