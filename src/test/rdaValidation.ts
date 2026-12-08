/* eslint-disable @typescript-eslint/naming-convention */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as annomod from '../tools/annomod';
import { TestCancellationTokenSource } from './cancellation';

/** Real archive lookup, extraction, annomod and live diagnostics, with only the editor UI isolated. */
export async function validateRdaPatch(folder: string, work: string, relativePath: string, source: string): Promise<any[]> {
  const extensionRoot = path.resolve(__dirname, '../..');
  const absolute = (relative: string) => path.resolve(extensionRoot, relative);
  const load = (file: string, overrides: Record<string, unknown>) => {
    const filename = path.resolve(__dirname, '..', file), localRequire = createRequire(filename);
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
    }, { filename });
    return exports;
  };
  const editor = {
    getGamePath: () => folder, isGamePathExtracted: () => false,
    getGamePathSetting: () => 'rdaFolder', hasGamePath: () => true, getModsFolder: () => undefined
  };
  const rda = load('data/rda.js', { '../editor': editor, vscode: {} });
  rda.init({ globalStorageUri: { fsPath: path.join(work, 'cache') }, asAbsolutePath: absolute });
  annomod.init(absolute);
  const mod = path.join(work, 'mod'), fileName = path.join(mod, relativePath);
  fs.mkdirSync(path.dirname(fileName), { recursive: true });
  fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ ModID: 'rda-validation-test', Anno: 7 }));
  fs.writeFileSync(fileName, source);
  let published: any[] = [];
  const position = (line: number, character: number): any => ({
    line, character, translate: (dl = 0, dc = 0) => position(line + dl, character + dc)
  });
  const doc = {
    fileName, version: 1, lineCount: source.split('\n').length, uri: { fsPath: fileName, scheme: 'file' }, languageId: 'anno-xml', getText: () => source,
    positionAt(offset: number) {
      const before = source.slice(0, offset).split('\n');
      return position(before.length - 1, before[before.length - 1].length);
    },
    lineAt(line: number) {
      const text = source.split('\n')[line];
      return { text, range: { start: position(line, 0), end: position(line, text.length) } };
    }
  };
  const live = load('languages/xml/diagnostics/life.js', {
    '../../../editor': editor, '../../../data/rda': rda,
    '../../../editor/formats': { isAssetsXml: () => path.basename(fileName) === 'assets.xml' },
    vscode: {
      CancellationTokenSource: TestCancellationTokenSource,
      window: { createTextEditorDecorationType: () => ({}), activeTextEditor: undefined },
      workspace: { getConfiguration: () => ({ get: () => 0 }) },
      languages: { createDiagnosticCollection: () => ({ set(_uri: unknown, items: any[]) { published = items; } }) },
      ThemeColor: class { constructor(public id: string) {} },
      Range: class { constructor(public start: unknown, public end: unknown) {} },
      DiagnosticSeverity: { Error: 0, Warning: 1 },
      Diagnostic: class { constructor(public range: unknown, public message: string, public severity: number) {} }
    }
  });
  await live.refresh({}, doc);
  return published;
}
