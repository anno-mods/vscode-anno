import * as vscode from 'vscode';

let _outputChannel: vscode.OutputChannel | undefined = undefined;
let _version: string | undefined;

export function init(version: string) { _version = version; }

export function show() {
  _getOutputChannel(true);
}

export function log(line: string) {
  console.log(line);
  _getOutputChannel().appendLine(line);
}

export function warn(line: string) {
  console.warn(line);
  _getOutputChannel().appendLine(line);
}

export function error(line: string) {
  console.error(line);
  _getOutputChannel().appendLine(line);
}

export function errorMessage(line: string) {
  console.error(line);
  _getOutputChannel().appendLine(line);
  vscode.window.showErrorMessage(line);
}

export function errorThrow(line: string): never {
  console.error(line);
  _getOutputChannel().appendLine(line);
  throw line;
}

function _getOutputChannel(show?: boolean) {
  if (!_outputChannel) {
    _outputChannel = vscode.window.createOutputChannel('Anno Modding Tools');
    _outputChannel.appendLine(`Anno Modding Tools${_version ? ' ' + _version : ''}`);
  }
  if (show) {
    _outputChannel.show(true);
  }
  return _outputChannel;
}
