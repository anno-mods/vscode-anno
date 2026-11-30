import { GameTarget, gameTargetArguments } from './gameTarget';
import { archiveTargetsAvailable } from './nativeGameData';
import { runTool, runToolSync, ToolCancellation } from './runtime';
import * as fs from 'fs';
import * as glob from 'glob';
import * as path from 'path';
import * as os from 'os';
import * as sax from 'sax';
import { StringDecoder } from 'string_decoder';

import * as anno from '../anno';
import { ModRegistry } from '../data/modRegistry';
import * as logger from '../utils/logger';

let _asAbsolutePath: (relative: string) => string;

export function init(asAbsolutePath: (relative: string) => string) {
  _asAbsolutePath = asAbsolutePath;
}

export function test(testFolder: string, modFolder: string, patchFile: string, tempFolder: string) {
  const game = anno.ModInfo.readVersion(modFolder) === anno.GameVersion.Anno8 ? '117' : '1800';
  let result = true;

  const inputFiles = glob.sync('**/*-input.xml', { cwd: testFolder, nodir: true });
  for (let inputFile of inputFiles) {

    const absoluteInputFile = path.join(testFolder, inputFile);
    let testerOutput;
    const maxBuffer = 20;
    try {
      const root = anno.findModRoot(patchFile);

      testerOutput = runToolSync(_asAbsolutePath('./external'), 'annomod', [
        'patch', game,
        '-o', path.join(tempFolder, 'patched.xml'),
        '-v',
        '-m', root,
        absoluteInputFile,
        patchFile], {
          cwd: tempFolder,
          maxBuffer: maxBuffer * 1024 * 1024
        });
    }
    catch (exception: any) {
      logger.error(`Test ${path.basename(inputFile)} failed with exception`);
      logger.error(exception.message);
      return false;
    }

    const logFile = path.join(tempFolder, path.basename(inputFile, '-input.xml') + '-patched.log');
    const logXmlFile = path.join(tempFolder, path.basename(inputFile, '-input.xml') + '-patched.xml');

    const absoluteExpectationFile = path.join(path.dirname(absoluteInputFile), path.basename(absoluteInputFile, '-input.xml') + '-expectation.xml');
    if (_sameWhenMinimized(absoluteExpectationFile, path.join(tempFolder, 'patched.xml'))) {
      logger.log(`Test ${path.basename(inputFile)} OK`);
    }
    else {
      fs.renameSync(path.join(tempFolder, 'patched.xml'), logXmlFile);
      logger.warn(`Test ${path.basename(inputFile)} failed`);
      if (testerOutput) {
        fs.writeFileSync(logFile, testerOutput.toString());
      }
      logger.warn(`Check ${logFile}`);
      result = false; // keep going on to produce full list of test results
    }
  }

  return result;
}

function parseIssue(line: string): IIssue | undefined {
  const regex = /\[(\w+)\]\s[^:]+:\s(.+)\s\((.+):(\d+)\)/;
  const match = regex.exec(line);

  if (match) {
    if (match[1] === 'debug') {
      const timeRegex = /(\d+)ms (\w+)/;
      const timeMatch = timeRegex.exec(match[2]);
      if (timeMatch) {
        return {
          error: false,
          time: parseInt(timeMatch[1]),
          modOpType: timeMatch[2] as 'ModOp' | 'Group' | 'Asset',
          message: match[2],
          file: match[3],
          line: Math.max(0, parseInt(match[4]) - 1)
        };
      }

      return undefined;
    }

    return {
      error: match[1] === 'error',
      message: match[2],
      file: match[3],
      line: Math.max(0, parseInt(match[4]) - 1)
    };
  }

  return undefined;
}

export interface IIssue {
  error: boolean
  message: string
  file: string
  line: number
  time?: number
  modOpType?: 'ModOp' | 'Group' | 'Asset'
}

function prepatchArguments(modInfo: anno.ModInfo | undefined, modsFolder: string | undefined): string[] {
  ModRegistry.use(modsFolder);
  return modInfo ? ModRegistry.resolveDependencies(modInfo, true).mods.flatMap(mod => ['-p', mod.path]) : [];
}

function issueRequest(vanillaXml: GameTarget, modPath: string, mainPatchFile: string, patchFile: string, patchContent: string,
  modsFolder: string | undefined) {
  const modInfo = anno.ModInfo.read(modPath);
  const root = modInfo ? [ '-m', modInfo.path ] : [];
  const version = modInfo?.game || anno.GameVersion.Auto;
  const game = version === anno.GameVersion.Anno8 ? '117' : '1800';

  const prepatch = prepatchArguments(modInfo, modsFolder);

  return { args: [
    'patch', game,
    '-s',
    '-v',
    '-i', patchFile,
    ...root,
    ...prepatch,
    ...gameTargetArguments(vanillaXml),
    mainPatchFile], options: {
    input: patchContent, encoding: 'utf8', cwd: modPath,
    maxBuffer: 20 * 1024 * 1024, timeout: 30000, killSignal: 'SIGKILL' as const
  } };
}

export function fetchIssues(vanillaXml: GameTarget, modPath: string, mainPatchFile: string,
  patchFile: string, patchContent: string, modsFolder: string | undefined): IIssue[] {
  patchFile = patchFile.replace(/\\/g, '/');
  try {
    const request = issueRequest(vanillaXml, modPath, mainPatchFile, patchFile, patchContent, modsFolder);
    const output = runToolSync(_asAbsolutePath('./external'), 'annomod', request.args, { ...request.options, encoding: 'utf8' });
    return issuesFromOutput(patchFile, output);
  } catch (error) { return issuesFromOutput(patchFile, String((error as any).stdout ?? ''), error); }
}

export async function fetchIssuesAsync(vanillaXml: GameTarget, modPath: string, mainPatchFile: string,
  patchFile: string, patchContent: string, modsFolder: string | undefined, cancellation?: ToolCancellation): Promise<IIssue[]> {
  patchFile = patchFile.replace(/\\/g, '/');
  try {
    const request = issueRequest(vanillaXml, modPath, mainPatchFile, patchFile, patchContent, modsFolder);
    const output = await runTool(_asAbsolutePath('./external'), 'annomod', request.args, request.options, cancellation);
    return issuesFromOutput(patchFile, output);
  } catch (error) {
    if (cancellation?.isCancellationRequested) { return []; }
    return issuesFromOutput(patchFile, String((error as any).stdout ?? ''), error);
  }
}

function issuesFromOutput(patchFile: string, testerOutput: string, failure?: any): IIssue[] {
  const removeNulls = <S>(value: S | null | undefined): value is S => value !== null && value !== undefined;
  const issues = testerOutput.split('\n')
    .filter(line => line.includes(patchFile))
    .map(line => line.match(/\[(?:debug|warning|error)\] .*/)?.[0])
    .filter(removeNulls)
    .map(parseIssue)
    .filter(removeNulls);
  if (failure && !issues.some(issue => issue.error)) {
    logger.error(`Fetching issues for '${path.basename(patchFile)}' failed with exception`);
    logger.error(failure.message);
    return [...issues, {
      error: true,
      modOpType: 'Group',
      message: failure.killed ? 'Live ModOp analysis exceeded its time limit or was cancelled.'
        : `Fetching issues for '${path.basename(patchFile)}' failed: ${failure.message ?? failure}`,
      file: patchFile,
      line: 0
    }];
  }
  return issues;
}

// The native compact diff indexes Asset/Text nodes. Other XML needs a full-document comparison.
function needsFullDocumentDiff(file: string): boolean {
  if (path.extname(file).toLowerCase() !== '.xml') { return false; }
  const parser = sax.parser(true);
  let root: string | undefined;
  const foundRoot = {};
  parser.onopentag = node => { root = node.name; throw foundRoot; };
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(4096), decoder = new StringDecoder('utf8');
    let length: number;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      parser.write(decoder.write(buffer.subarray(0, length)));
    }
    parser.write(decoder.end()).close();
  } catch (error) {
    if (error !== foundRoot) { throw error; }
  } finally { fs.closeSync(fd); }
  return !['AssetList', 'Assets', 'TextExport', 'Texts', 'Templates'].includes(root ?? '');
}

function fullDocumentDiff(originalPath: string, patchContent: string, patchFilePath: string, modPath: string,
  game: string, prepatch: string[]) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-diff-'));
  try {
    const output = path.join(temp, 'patched.xml');
    const relative = path.relative(modPath, patchFilePath);
    const options = { cwd: path.dirname(patchFilePath), encoding: 'utf8' as const,
      timeout: 30000, maxBuffer: 50 * 1024 * 1024 };
    let baseline = originalPath, log = '';
    // Native -p routes ordinary XML prerequisites to assets.xml. Apply the matching
    // game-relative files explicitly instead, preserving their own mod roots/includes.
    for (let i = 1; i < prepatch.length; i += 2) {
      const dependency = prepatch[i], patch = path.join(dependency, relative);
      if (!fs.existsSync(patch)) { continue; }
      const next = path.join(temp, `prerequisite-${i}.xml`);
      log += runToolSync(_asAbsolutePath('./external'), 'annomod', [
        'patch', game, baseline, patch, '-m', dependency, '-o', next
      ], options);
      baseline = next;
    }
    const args = ['patch', game, '-i', relative, baseline, patchFilePath, '-m', modPath, '-o', output];
    // Serialize both sides consistently so formatting alone does not appear as a change.
    runToolSync(_asAbsolutePath('./external'), 'annomod', args, { ...options, input: '<ModOps/>' });
    const original = fs.readFileSync(output, 'utf8');
    log += runToolSync(_asAbsolutePath('./external'), 'annomod', args, { ...options, input: patchContent });
    return { original, patched: fs.readFileSync(output, 'utf8'), log };
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function diff(originalPath: GameTarget, patchContent: string, patchFilePath: string, modPath: string,
  modsFolder: string | undefined) {
  if (!originalPath || !patchContent) {
    return { original: '', patched: '', log: ''};
  }

  const workingDir = path.resolve(path.dirname(patchFilePath));
  const maxBuffer = 50;

  ModRegistry.use(modsFolder);
  patchFilePath = patchFilePath.replace(/\\/g, '/');
  // TODO modInfo is usually already available, pass as argument
  const modInfo = anno.ModInfo.read(modPath);
  const version = modInfo?.game || anno.GameVersion.Auto;
  const game = version === anno.GameVersion.Anno8 ? '117' : '1800';

  const prepatch = prepatchArguments(modInfo, modsFolder);

  try {
    if (typeof originalPath === 'string' && !archiveTargetsAvailable(_asAbsolutePath('./external')) && needsFullDocumentDiff(originalPath)) {
      return fullDocumentDiff(originalPath, patchContent, patchFilePath, modPath, game, prepatch);
    }
    const modRelativePath = path.relative(modPath, patchFilePath);

    const res = runToolSync(_asAbsolutePath('./external'), 'annomod', [
        'diff', game,
        '-i', modRelativePath,
        ...prepatch,
        ...gameTargetArguments(originalPath),
        patchFilePath,
        '-m', modPath
      ],
      {
        cwd: workingDir,
        input: patchContent,
        encoding: 'utf-8',
        maxBuffer: maxBuffer * 1024 * 1024
    });
    const split = res.split('##annodiff##');
    return { original: split[2], patched: split[1], log: split[0] };
  }
  catch (e) {
    if ((<Error>e).message.endsWith('ENOBUFS')) {
      throw new Error(`Diff exceeds ${maxBuffer} MB!`);
    }
    logger.error((<Error>e).message);
    throw e;
  }
}

function _sameWhenMinimized(expectation: string, patched: string) {
  // remove empty lines from patched to simply checking
  const patchedContent = fs.readFileSync(patched, 'utf8').replace('\r', '').split('\n').map((e) => e.trim()).filter((e) => e);
  // keep empty lines to have correct line output for user
  const expectedContent = fs.readFileSync(expectation, 'utf8').replace('\r', '').split('\n').map((e) => e.trim());

  let patchedLine = -1;
  let line = -1;
  while (line < expectedContent.length && patchedLine < patchedContent.length) {
    patchedLine++;
    line++;
    // skip empty lines, patchedContent does not have empty lines
    while (expectedContent[line] === '' && line < expectedContent.length) {
      line++;
    }

    if (line >= expectedContent.length || patchedLine >= patchedContent.length) {
      break;
    }

    if (expectedContent[line].replace(/\s/, '') !== patchedContent[patchedLine].replace(/\s/, '')) {
      logger.warn(`Issue at line ${line + 1}`);
      logger.warn(`${expectedContent[line]} != ${patchedContent[patchedLine]}`);
      if (expectedContent[line].indexOf('--') !== -1) {
        logger.warn('It looks like you have comments in the *-expectation.xml file. The XML patcher removes them unfortunately. It\'s OK to keep them in the *-input.xml');
      }
      return false;
    }
  }

  // we may have ending empty lines
  while (expectedContent[line] === '' && line < expectedContent.length) {
    line++;
  }

  const expectedLeft = expectedContent.length - line;
  const patchedLeft = patchedContent.length - patchedLine;

  const missingLines = expectedLeft + patchedLeft;
  if (missingLines !== 0) {
    const content = patchedLeft > 0 ? patchedContent : expectedContent;
    const startMissing = patchedLeft > 0 ? patchedLine : line;
    logger.warn(`${patchedLeft > 0 ? 'Expectation' : 'Result'} is missing ${missingLines} lines`);
    for (let missingLine = 0; missingLine < Math.min(5, missingLines); missingLine++) {
      logger.warn(`${content[startMissing + missingLine]}`);
    }
    return false;
  }

  return true;
}

export function show(guid: string|number, filePath: GameTarget, version: anno.GameVersion) {
  const game = version === anno.GameVersion.Anno8 ? '117' : '1800';

  try {
    const res = runToolSync(_asAbsolutePath('./external'), 'annomod', ['show', game, ...gameTargetArguments(filePath), guid.toString()]);
    return res.toString();
  }
  catch (e)
  {
    logger.errorMessage((<Error>e).message);
    throw e;
  }
}
