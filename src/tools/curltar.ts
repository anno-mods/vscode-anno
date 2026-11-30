import * as child from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as fsutils from '../utils/fsutils';

export interface ILogger {
  log: (text: string) => void;
  warn: (text: string) => void;
  error: (text: string) => void;
}

export function downloadFile(sourceUrl: string, targetPath: string, logger?: ILogger) {
  const directory = path.dirname(targetPath);
  fsutils.ensureDir(directory);
  const staging = fs.mkdtempSync(path.join(directory, '.download-'));
  const temporary = path.join(staging, path.basename(targetPath));
  try {
    child.execFileSync('curl', ['-fL', '-o', temporary, sourceUrl]);
    fs.renameSync(temporary, targetPath);
  }
  catch (e) {
    logger?.error((e as Error).message);
    throw e;
  }
  finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

export function extractZip(sourceZipPath: string, targetPath: string, logger?: ILogger) {
  fsutils.ensureDir(targetPath);
  try {
    if (process.platform === 'win32') {
      // Git's GNU tar may precede Windows' ZIP-capable bsdtar on PATH.
      const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
      child.execFileSync(tar, ['-xf', sourceZipPath, '-C', targetPath]);
    }
    else {
      // GNU tar cannot read ZIP archives; unzip is available on macOS and Linux.
      child.execFileSync('unzip', ['-o', sourceZipPath, '-d', targetPath]);
    }
  }
  catch (e) {
    logger?.error((e as Error).message);
    throw e;
  }
}
