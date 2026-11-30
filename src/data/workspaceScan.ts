/** Broad workspace discovery should not index tools, generated copies or caches.
 * Explicit mod roots are still scanned, even when their own name is in this list.
 */
export const WORKSPACE_SCAN_IGNORES = [
  '.git', '.hg', '.svn', 'node_modules', '.vscode-test', '.modcache', '.rda-extraction',
  '__pycache__', '.pytest_cache', 'coverage', 'dist', 'out', 'build', 'release', 'tmp', 'temp'
];
export const WORKSPACE_SCAN_GLOB = `**/{${WORKSPACE_SCAN_IGNORES.join(',')}}/**`;
export const skipWorkspaceDirectory = (name: string) => WORKSPACE_SCAN_IGNORES.includes(name.toLowerCase());
