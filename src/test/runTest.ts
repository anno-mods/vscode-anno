import * as path from 'path';
import * as fs from 'fs';

import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';

async function main() {
	try {
		// The folder containing the Extension Manifest package.json
		// Passed to `--extensionDevelopmentPath`
		const extensionDevelopmentPath = path.resolve(__dirname, '../../');

		// The path to test runner
		// Passed to --extensionTestsPath
		const extensionTestsPath = path.resolve(__dirname, './suite/index');

        let vscodeExecutablePath = process.env.VSCODE_EXECUTABLE_PATH;
        if (!vscodeExecutablePath) {
            vscodeExecutablePath = await downloadAndUnzipVSCode({ extensionDevelopmentPath });
            // Recent macOS builds renamed Electron to Code; the older test helper
            // still returns the previous executable name.
            if (process.platform === 'darwin' && !fs.existsSync(vscodeExecutablePath)) {
                const renamed = path.join(path.dirname(vscodeExecutablePath), 'Code');
                if (fs.existsSync(renamed)) { vscodeExecutablePath = renamed; }
            }
        }
		// Run the downloaded or explicitly selected VS Code test host.
		await runTests({
			extensionDevelopmentPath,
			extensionTestsPath,
			vscodeExecutablePath,
			launchArgs: process.platform === 'linux' && process.env.CI
				? ['--disable-extensions', '--no-sandbox'] : ['--disable-extensions']
		});
	} catch (err) {
		console.error('Failed to run tests', err);
		process.exit(1);
	}
}

main();
