import * as fs from 'fs';
import * as path from 'path';

/** Discover archives without reading their contents. Native annomod owns file selection. */
export function anno1800Archives(folder: string): string[] {
  try { if (fs.statSync(folder).isFile() && /\.rda$/i.test(folder)) { return [folder]; } } catch { return []; }
  const list = (root: string) => {
    try {
      return fs.readdirSync(root, { withFileTypes: true }).filter(file => file.isFile() && /\.rda$/i.test(file.name))
        .map(file => path.join(root, file.name));
    } catch { return []; }
  };
  const direct = list(folder);
  return (direct.length ? direct : list(path.join(folder, 'maindata')))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'en', { numeric: true, sensitivity: 'base' }));
}


export function archiveSignature(archive: string): string {
  const stat = fs.statSync(archive);
  return JSON.stringify([path.resolve(archive), stat.size, stat.mtimeMs, stat.ctimeMs]);
}
