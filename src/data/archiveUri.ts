import * as path from 'path';
import { URLSearchParams } from 'url';
import * as vscode from 'vscode';
import { GameVersion, gameSettingsId } from '../anno';

export const ARCHIVE_SCHEME = 'annorda';
export function archiveRoot(source: string, version: GameVersion): vscode.Uri {
  return vscode.Uri.from({ scheme: ARCHIVE_SCHEME, authority: gameSettingsId(version), path: '/', query: new URLSearchParams({ source: path.resolve(source) }).toString() });
}
export function archiveSource(uri: vscode.Uri): { source: string; version: GameVersion; relative: string } {
  const source = new URLSearchParams(uri.query).get('source');
  const version = uri.authority === '1800' ? GameVersion.Anno7 : uri.authority === '117' ? GameVersion.Anno8 : uri.authority === '2070' ? GameVersion.Anno5 : undefined;
  if (uri.scheme !== ARCHIVE_SCHEME || !version || !source || !path.isAbsolute(source) || source.includes('\0')) { throw vscode.FileSystemError.Unavailable('Invalid game-data mount'); }
  const relative = uri.path.replace(/^\//, '');
  if (relative.split('/').some(part => part === '..' || part === '.') || relative.includes('\\') || relative.includes('\0') || relative.includes(':')) { throw vscode.FileSystemError.NoPermissions(uri); }
  return { source, version, relative };
}
