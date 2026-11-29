import { gameDataTool, nativeGameDataAvailable } from './nativeGameData';
import { runToolSync } from './runtime';
import * as fs from 'fs';
import * as path from 'path';
import * as logger from '../utils/logger';


export function extract(rdaFilePath: string, outputPath: string, filter: string,
  asAbsolutePath: (relative: string) => string, version?: number) {


  fs.mkdirSync(outputPath, { recursive: true });

  const absolutePath = path.join(outputPath, filter);
  if (fs.existsSync(absolutePath)) {
    try {
      fs.rmSync(absolutePath);
    }
    catch (exception: any) {
      logger.error(`Extract ${path.basename(rdaFilePath)} failed with exception:`);
      logger.error(exception.message);
      return false;
    }
  }

  filter = filter.replace(/\\/g, '/');

  if (version !== undefined && nativeGameDataAvailable(asAbsolutePath('./external'), version)) {
    try {
      const data = runToolSync(asAbsolutePath('./external'), gameDataTool(version), ['-c', 'read', '--source', rdaFilePath, filter],
        { stdio: 'pipe', timeout: 120000, maxBuffer: 512 * 1024 * 1024 });
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, data);
      return true;
    } catch (error: any) { logger.error(`Extract ${path.basename(rdaFilePath)} failed: ${error.message}`); return false; }
  }

  let output;
  try {
    output = runToolSync(asAbsolutePath('./external'), 'rda', [
      'extract', '-f', rdaFilePath,
      '--filter', `^${filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      '-y', '-o', outputPath,
      '-n'
    ]);
  }
  catch (exception: any) {
    logger.error(`Extract ${path.basename(rdaFilePath)} failed with exception:`);
    logger.error(exception.message);
    return false;
  }

  if (output.toString().startsWith('Nothing left to extract, all files were filtered out')) {
    logger.error(`Extract ${path.basename(rdaFilePath)} failed. ${filter} not found.`);
    return false;
  }

  if (!fs.existsSync(absolutePath)) {
    logger.error(`Extract ${path.basename(rdaFilePath)} failed with error:`);
    logger.error(output.toString());
    return false;
  }

  return true;
}
