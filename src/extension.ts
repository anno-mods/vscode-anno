import * as vscode from 'vscode';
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
import * as archiveFileSystem from './data/archiveFileSystem';
import * as workspaceMods from './data/workspaceMods';
import * as annomod from './tools/annomod';
import { disposeAnnomodSessions } from './tools/annomodSession';
import { registerDdsViewer } from './features/ddsViewer';

import * as logger from './utils/logger';
import * as channel from './features/channel';
import { SymbolRegistry } from './data/symbols';
import * as assetMetadata from './data/assetMetadata';
import { migrate1800Settings } from './editor/settings';


export async function activate(context: vscode.ExtensionContext) {
	channel.init(context.extension.packageJSON.version);
	logger.set(channel);
	await migrate1800Settings(vscode.workspace, vscode.ConfigurationTarget, logger.warn);

	rda.init(context);
	annomod.init(context.asAbsolutePath);
	assetMetadata.activate(context);

	annoContext.activate(context);
	workspaceMods.activate(context);
	archiveFileSystem.activate(context);

	rdp.init(context.asAbsolutePath('./external/'));
	dds.init(context.asAbsolutePath('./external/'));

	context.subscriptions.push(...registerGuidUtilsProvider(context));

	cfg.activate(context);
	cf7.activate(context);
	ifo.activate(context);
	xml.activate(context);
	schemas.activate(context);
	wordSelector.activate(context);

	editor.activate(context);
	editor.onDidChangeGamePath(() => SymbolRegistry.resetVanilla());

	statusBar.activate(context);
	autoIncludes.activate(context);
	toolAvailability.activate(context);
	commands.registerCommands(context);
	registerDdsViewer(context);
}

// this method is called when your extension is deactivated
export function deactivate() { disposeAnnomodSessions(); }
