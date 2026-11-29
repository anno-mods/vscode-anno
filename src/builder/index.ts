import * as path from 'path';
import { ILogger } from './Converter';
import { buildMods, BuildCancellation } from '../tools/build';

/** Compatibility facade for editor callers. Build orchestration belongs to annomod. */
export class ModBuilder {
  constructor(private logger: ILogger, private asAbsolutePath: (relative: string) => string,
    private variables: { [index: string]: string }) {}

  build(filePath: string, options: { refreshAssets?: boolean; cancellation?: BuildCancellation } = {}): Promise<boolean> {
    return buildMods(this.asAbsolutePath('./external'), [path.resolve(filePath)], {
      output: this.variables.annoMods || path.resolve('out'), annoRda: this.variables.annoRda,
      ...options
    }, this.logger);
  }
}
