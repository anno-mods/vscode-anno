import { IMinimatch, Minimatch } from 'minimatch';

/** Broad workspace discovery should not index tools, generated copies or caches.
 * Explicit mod roots are still scanned, even when their own name is in this list.
 */
export const WORKSPACE_SCAN_IGNORES = [
  '.git', '.hg', '.svn', 'node_modules', '.vscode-test', '.modcache', '.rda-extraction',
  '__pycache__', '.pytest_cache', 'coverage', 'dist', 'out', 'build', 'release', 'tmp', 'temp'
];
export const WORKSPACE_SCAN_GLOB = `**/{${WORKSPACE_SCAN_IGNORES.join(',')}}/**`;
export const skipWorkspaceDirectory = (name: string) => WORKSPACE_SCAN_IGNORES.includes(name.toLowerCase());

/** Enabled `anno.scanExclude` entries: workspace-relative globs, shaped like `files.exclude`. */
export function scanExcludePatterns(setting: unknown): string[] {
  if (!setting || typeof setting !== 'object' || Array.isArray(setting)) { return []; }
  return Object.entries(setting as Record<string, unknown>)
    .filter(([, enabled]) => enabled === true)
    .map(([pattern]) => pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(pattern => pattern !== '');
}

/** Each pattern and, when it names a folder, everything below it. */
export function scanExcludeGlobs(patterns: readonly string[]): string[] {
  return patterns.flatMap(pattern => [pattern, `${pattern}/**`]);
}

// Match literal ! and # prefixes, as glob does.
const matchOptions = { dot: true, nonegate: true, nocomment: true };
const matchers = new Map<string, IMinimatch>();
const outside = (relative: string) => relative === '..' || relative.startsWith('../') || /^([a-z]:)?\//i.test(relative);

/** Whether a workspace-relative path is excluded, directly or through a folder above it. */
export function isScanExcluded(relativePath: string, patterns: readonly string[]): boolean {
  const relative = relativePath.replace(/\\/g, '/');
  if (!relative || outside(relative)) { return false; }
  return scanExcludeGlobs(patterns).some(glob => {
    let matcher = matchers.get(glob);
    if (!matcher) { matcher = new Minimatch(glob, matchOptions); matchers.set(glob, matcher); }
    return matcher.match(relative);
  });
}

/** Ignore globs for a disk scan rooted at a workspace-relative folder.
 * A root inside an excluded folder is still scanned: open mods and their dependencies need their assets.
 * Match each glob prefix against the root; retain globstars that can also match deeper folders.
 */
export function scanExcludeIgnores(rootRelativePath: string, patterns: readonly string[]): string[] {
  const root = rootRelativePath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (outside(root)) { return []; }
  const below = new Set<string>();
  for (const pattern of patterns) {
    // Minimatch expands braces before splitting a pattern into path segments.
    const expanded = (new Minimatch(pattern, matchOptions) as IMinimatch & { globSet: string[] }).globSet;
    for (const glob of expanded) {
      const parts = glob.split('/');
      for (let i = 0; i < parts.length; i++) {
        if (i > 0 && parts[i - 1] === '**') { continue; }
        const prefix = parts.slice(0, i + (parts[i] === '**' ? 1 : 0)).join('/');
        if ((root === '' || root === '.') ? prefix !== '' && prefix !== '**'
          : !new Minimatch(prefix, matchOptions).match(root)) { continue; }
        const suffix = parts.slice(i).join('/');
        // An explicitly requested mod must not exclude itself or all its contents.
        if (parts.slice(i).every(part => part === '**')) { continue; }
        below.add(suffix);
      }
    }
  }
  return scanExcludeGlobs([...below]);
}
