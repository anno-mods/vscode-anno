import * as vscode from 'vscode';
import { performance } from 'perf_hooks';
import * as annoContext from './editor/modContext';
import { registerGuidUtilsProvider } from './features/guidUtilsProvider';
import * as dds from './tools/dds';
import * as rdp from './tools/rdp';
import * as commands from './features/commands';
import * as autoIncludes from './features/autoIncludes';
import * as toolAvailability from './features/toolAvailability';
import * as cfg from './languages/cfg';
import * as cf7 from './languages/cf7';
import * as ifo from './languages/ifo';
import * as schemas from './languages/schemas';
import * as wordSelector from './languages/wordSelector';
import * as xml from './languages/xml';
import * as statusBar from './features/statusBar';
import * as rda from './data/rda';
import * as editor from './editor';
import * as annomod from './tools/annomod';

import * as logger from './utils/logger';
import * as channel from './features/channel';
import { SymbolRegistry } from './data/symbols';
import * as assetMetadata from './data/assetMetadata';


export function activate(context: vscode.ExtensionContext) {
	logger.set(channel);
	const started = performance.now();
	const phases: string[] = [];
	const measure = (name: string, action: () => unknown) => {
		const start = performance.now();
		action();
		phases.push(`${name}=${Math.round(performance.now() - start)}ms`);
	};

	rda.init(context);
	annomod.init(context.asAbsolutePath);
	measure('metadata setup', () => assetMetadata.activate(context));

	annoContext.activate(context);

	rdp.init(context.asAbsolutePath('./external/'));
	dds.init(context.asAbsolutePath('./external/'));

	measure('mod and symbol setup', () => context.subscriptions.push(...registerGuidUtilsProvider(context)));

	measure('language setup', () => {
		cfg.activate(context);
		cf7.activate(context);
		ifo.activate(context);
		xml.activate(context);
		schemas.activate(context);
		wordSelector.activate(context);
	});

	measure('editor setup', () => editor.activate(context));
	editor.onDidChangeGamePath(() => SymbolRegistry.resetVanilla());

	measure('remaining features', () => {
		statusBar.activate(context);
		autoIncludes.activate(context);
		toolAvailability.activate(context);
		commands.registerCommands(context);
	});
	logger.log(`[startup] Activation: ${Math.round(performance.now() - started)}ms (${phases.join(', ')}). Background loading may still be running.`);
}

// this method is called when your extension is deactivated
export function deactivate() {}
