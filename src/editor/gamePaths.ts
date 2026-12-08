import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getSetting, inspectSetting } from './settings';
import { isAnno117ArchivePath, isAnno117Installation, isExtractedAnno117Path } from '../anno/paths';
import * as vscode from 'vscode';

import * as modContext from './modContext';
import * as anno from '../anno';
import { anno1800Archives } from '../data/rdaIndex';

const ANNO8_SEARCH_PATHS = [
  `C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Anno 117`,
  `C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Anno 117 - Pax Romana - Demo`,
  `D:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Anno 117`,
  `D:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Anno 117 - Pax Romana - Demo`
]

export interface GamePathOptions {
  filePath?: string;
  uri?: vscode.Uri;
  version?: anno.GameVersion;
}

function configuration(options?: GamePathOptions) {
  const uri = options?.uri ?? (options?.filePath ? vscode.Uri.file(options.filePath) : vscode.window?.activeTextEditor?.document.uri);
  return vscode.workspace.getConfiguration('anno', uri);
}

export class GamePaths {
  public static activate(context: vscode.ExtensionContext): vscode.Disposable[] {
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('anno.117.gamePath') || event.affectsConfiguration('anno.2070.gamePath') || event.affectsConfiguration('anno.rdaFolder') || event.affectsConfiguration('anno.1800.gamePath')) {
        for (let listener of GamePaths._onDidChangeGamePath) {
          listener();
        }
      }
    });

    return [
      vscode.commands.registerCommand('anno-modding-tools.configureGamePath', GamePaths.configureGamePath),
      vscode.commands.registerCommand('anno-modding-tools.selectAnno117GamePath', GamePaths.selectGamePath),
      vscode.commands.registerCommand('anno-modding-tools.selectAnno117ModsFolder', GamePaths.selectModsFolder)
    ];
  }

  // events

  static _onDidChangeGamePath: (() => void)[] = []
  public static onDidChangeGamePath(listener: (() => void)) {
    GamePaths._onDidChangeGamePath.push(listener);
  }

  // modsFolder

  public static getModsFolder(options?: GamePathOptions): string | undefined {
    const config = configuration(options);

    const version = options?.version ?? modContext.getVersion();

    if (version === anno.GameVersion.Anno5) {
      return config.get<string>('2070.modsFolder')?.trim() || undefined;
    }
    if (version === anno.GameVersion.Anno8) {
      const gamePath = config.get<string>('117.gamePath');
      const modsFolder = config.get<string>('117.modsFolder')?.trim() || undefined;
      if (!modsFolder && gamePath && GamePaths.isValidGamePath(gamePath, true)) {
        return path.join(gamePath, 'mods');
      }
      return modsFolder;
    }
    else {
      return getSetting<string>(config, '1800.modsFolder')?.trim() || undefined;
    }
  }

  public static ensureModsFolder(options?: GamePathOptions): boolean {
    const modsFolder = GamePaths.getModsFolder(options);

    const version = options?.version ?? modContext.getVersion();
    const pathSetting = `anno.${anno.gameSettingsId(version)}.modsFolder`;
    const settingsFocus = version === anno.GameVersion.Anno8 ? 'anno.117.gamePath mods' : pathSetting;

    const exists = modsFolder && fs.existsSync(modsFolder);

    if (!exists && modsFolder && fs.existsSync(path.dirname(modsFolder))) {
      try {
        fs.mkdirSync(modsFolder);
      } catch {}
    }

    if (!modsFolder || !fs.existsSync(modsFolder)) {
      const goSettings = 'Change Settings';
      (async() => {
        const chosen = await vscode.window.showErrorMessage("Your `" + pathSetting + "` is not set up correctly.", goSettings);
        if (chosen === goSettings) {
          vscode.commands.executeCommand('workbench.action.openSettings', settingsFocus);
        }
      })();
      return false;
    }

    return true;
  }

  static async selectModsFolder(fileUri: vscode.Uri) {
    const config = vscode.workspace.getConfiguration('anno');

    const gamePath = config.get<string>('117.gamePath');
    const isArchiveGamePath = gamePath && GamePaths.isValidGamePath(gamePath, true);
    const initialModsFolder = config.get<string>('117.modsFolder');
    let modsFolder = initialModsFolder;
    if (!modsFolder && isArchiveGamePath) {
      modsFolder = path.join(gamePath, 'mods');
      if (fs.existsSync(gamePath) && !fs.existsSync(modsFolder)) {
        fs.mkdirSync(modsFolder);
      }
    }

    const result = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(modsFolder ?? ''),
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select Anno 117 Mods Folder'
    });

    if (!result) {
      return;
    }

    modsFolder = result[0].fsPath;

    if (isArchiveGamePath && normalizeWithDrive(modsFolder) === normalizeWithDrive(path.join(gamePath, 'mods'))) {
      modsFolder = '';
    }

    await config.update('117.modsFolder', modsFolder, vscode.ConfigurationTarget.Global);
  }

  // gamePath

  public static getGamePath(options?: GamePathOptions): string | undefined {
    const config = configuration(options);

    const version = options?.version ?? modContext.getVersion();

    if (version === anno.GameVersion.Anno5) { return config.get<string>('2070.gamePath'); }
    if (version === anno.GameVersion.Anno8) {
      const gamePath = config.get<string>('117.gamePath');
      // TODO check if valid?
      return gamePath;
    }
    else {
      return getSetting<string>(config, '1800.gamePath');
    }
  }

  public static ensureGamePath(options?: GamePathOptions): boolean {
    const config = configuration(options);
    const version = options?.version ?? modContext.getVersion();

    let valid = false;

    if (version === anno.GameVersion.Anno5) {
      const folder = config.get<string>('2070.gamePath');
      valid = !!folder && (fs.existsSync(path.join(folder, anno.ANNO5_ASSETS_PATH, 'assets.xml')) || anno1800Archives(folder).length > 0);
      if (!valid) {
        void vscode.window.showErrorMessage('Configure `anno.2070.gamePath` with your Anno 2070 installation, archive folder, or extracted data.');
      }
      return valid;
    }
    if (version === anno.GameVersion.Anno7) {
      const annoMods: string | undefined = getSetting<string>(config, '1800.gamePath');

      valid = !!annoMods && (fs.existsSync(path.join(annoMods, anno.ANNO7_ASSETS_PATH)) || anno1800Archives(annoMods).length > 0);

      if (!valid) {
        const goSettings = 'Change Settings';
        (async() => {
          const chosen = await vscode.window.showErrorMessage("`anno.1800.gamePath` is not set up correctly.\n\nChoose extracted data, a folder containing `.rda` files, or an Anno 1800 installation.", goSettings);
          if (chosen === goSettings) {
            vscode.commands.executeCommand('workbench.action.openSettings', 'anno.1800.gamePath');
          }
        })();
        return false;
      }
    }
    else if (version === anno.GameVersion.Anno8) {
      const annoMods: string | undefined = config.get<string>('117.gamePath');

      const validGamePath = annoMods !== undefined && annoMods !== "" && GamePaths.isValidGamePath(annoMods);

      valid = validGamePath;

      if (!valid) {
        const goSettings = 'Change Settings';
        (async() => {
          const chosen = await vscode.window.showErrorMessage("`anno.117.gamePath` is not set up correctly.\n\nIt does not contain `maindata/config.rda`, `Bin/Win64/Anno117.exe` or `"
            + anno.ANNO8_ASSETS_PATH + "/assets.xml`.", goSettings);
          if (chosen === goSettings) {
            vscode.commands.executeCommand('workbench.action.openSettings', 'anno.117.gamePath');
          }
        })();
        return false;
      }
    }
    else {
      vscode.window.showErrorMessage("Something went wrong. The game version isn't set.");
      return false;
    }

    return true;
  }

  public static hasGamePath(options?: GamePathOptions): boolean {
    const config = configuration(options);

    const version = options?.version ?? modContext.getVersion();

    if (version === anno.GameVersion.Anno5) { return !!config.get<string>('2070.gamePath')?.trim(); }
    if (version === anno.GameVersion.Anno8) {
      const gamePath = config.get<string>('117.gamePath');
      return gamePath !== undefined && gamePath !== "";
    }
    else {
      const rdaFolder = getSetting<string>(config, '1800.gamePath');
      return rdaFolder !== undefined && rdaFolder !== '';
    }
  }

  public static getGamePathSetting(options?: GamePathOptions): string {
    return `${anno.gameSettingsId(options?.version ?? modContext.getVersion())}.gamePath`;
  }

  static async configureGamePath(version: anno.GameVersion, uri: vscode.Uri) {
    if (![anno.GameVersion.Anno5, anno.GameVersion.Anno7, anno.GameVersion.Anno8].includes(version)) { return; }
    const options = { version, uri };
    const initial = GamePaths.getGamePath(options) || (version === anno.GameVersion.Anno8 ? GamePaths.detectGamePath() : undefined);
    const selected = await vscode.window.showOpenDialog({
      defaultUri: initial ? vscode.Uri.file(initial) : undefined,
      canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      openLabel: `Select ${anno.gameVersionName(version)} Game Path`
    });
    if (!selected?.length) { return; }
    const folder = version === anno.GameVersion.Anno8 ? GamePaths.correctGamePath(selected[0].fsPath) : selected[0].fsPath;
    const assetPath = version === anno.GameVersion.Anno5 ? anno.ANNO5_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
    const valid = version === anno.GameVersion.Anno8 ? GamePaths.isValidGamePath(folder)
      : fs.existsSync(path.join(folder, assetPath, 'assets.xml')) || anno1800Archives(folder).length > 0;
    if (!valid) {
      void vscode.window.showErrorMessage(`No ${anno.gameVersionName(version)} game data found. Select the game installation, a folder containing .rda archives, or extracted game data.`);
      return;
    }
    const config = configuration(options), key = `${anno.gameSettingsId(version)}.gamePath`;
    const existing = version === anno.GameVersion.Anno7 ? inspectSetting<string>(config, '1800.gamePath') : config.inspect<string>(key);
    const target = existing?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
      : existing?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await config.update(key, folder, target);
  }

  static async selectGamePath(fileUri: vscode.Uri) {
    const config = vscode.workspace.getConfiguration('anno');

    const initialGamePath = config.get<string>('117.gamePath');
    let gamePath = initialGamePath;
    if (!gamePath) {
      gamePath = GamePaths.detectGamePath() ?? '';
    }

    const skipDialog = false; // (initialGamePath !== gamePath && SelectPathCommands.isValidGamePath(gamePath));
    if (!skipDialog) {
      const result = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(gamePath),
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select Anno 117 Game Path'
      });

      if (!result) {
        return;
      }

      gamePath = result[0].fsPath;
    }

    if (!GamePaths.isValidGamePath(gamePath)) {
      // auto correct selecting the executable path
      gamePath = GamePaths.correctGamePath(gamePath);
    }

    await config.update('117.gamePath', gamePath, vscode.ConfigurationTarget.Global);

    if (!GamePaths.isValidGamePath(gamePath)) {
      vscode.window.showErrorMessage(
        `Didn't find \`Bin/Win64/Anno117.exe\`, \`maindata/config.rda\` or \`${anno.ANNO8_ASSETS_PATH}/assets.xml\` in the specified location.`);
    }
    else {
      vscode.window.showInformationMessage("Valid Anno 117 installation found.");
    }
  }

  static detectGamePath(): string | undefined {
    for (const gamePath of ANNO8_SEARCH_PATHS) {
      if (fs.existsSync(gamePath)) {
        return gamePath;
      }
    }

    const home = os.homedir();
    const steamFolders = process.platform === 'darwin'
      ? [path.join(home, 'Library/Application Support/Steam/steamapps/common')]
      : [path.join(home, '.local/share/Steam/steamapps/common'), path.join(home, '.steam/steam/steamapps/common')];
    for (const folder of steamFolders) {
      if (!fs.existsSync(folder)) { continue; }
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const candidate = path.join(folder, entry.name);
        if (entry.isDirectory() && isAnno117Installation(candidate)) { return candidate; }
      }
    }
    return undefined;
  }

  static correctGamePath(folderPath: string): string {
    if (fs.existsSync(path.join(folderPath, "Anno117.exe"))
      || fs.existsSync(path.join(folderPath, "Anno8.exe"))) {
        return path.normalize(path.join(folderPath, "../../"));
    }

    return folderPath;
  }

  static isValidGamePath(folderPath: string, archiveOnly: boolean = false): boolean {
    return (!archiveOnly && isExtractedAnno117Path(folderPath)) || isAnno117ArchivePath(folderPath);
  }

  static isExtractedGamePath(folderPath: string): boolean {
    return isExtractedAnno117Path(folderPath);
  }

  public static isGamePathExtracted(options?: GamePathOptions): boolean {
    const version = options?.version ?? modContext.getVersion();
    if (version === anno.GameVersion.Anno5 || version === anno.GameVersion.Anno7) {
      const folder = GamePaths.getGamePath(options);
      // Preserve the extracted-folder layout, including partial extractions.
      return !!folder && fs.existsSync(path.join(folder, version === anno.GameVersion.Anno5 ? anno.ANNO5_ASSETS_PATH : anno.ANNO7_ASSETS_PATH));
    }
    if (version === anno.GameVersion.Anno8) {
      const gamePath = GamePaths.getGamePath(options);
      return gamePath !== undefined && GamePaths.isExtractedGamePath(gamePath);
    }
    return false;
  }
}

function normalizeWithDrive(filePath: string) {
  let normalized = path.normalize(filePath);

  if (process.platform === 'win32' && /^[a-zA-Z]:/.test(normalized)) {
    normalized = normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }

  return normalized;
}
