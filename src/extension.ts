import * as vscode from "vscode";
import {
  LanguageClient,
  LanguageClientOptions,
  RevealOutputChannelOn,
  ServerOptions,
} from "vscode-languageclient/node";
import { BloodCompletionProvider } from "./completionProvider";
import {
  isMissingCommandError,
  normalizeServerArgs,
  resolveServerCommandDetailed,
  ServerCommandResolution,
} from "./config";

const CONFIG_SECTION = "blood.lsp";
const COMPLETION_CONFIG_SECTION = "blood.completion";
const LANGUAGE_ID = "blood";
const OUTPUT_CHANNEL_NAME = "Blood Language Server";

let client: LanguageClient | undefined;
let bloodFileWatcher: vscode.FileSystemWatcher | undefined;
let outputChannel: vscode.LogOutputChannel | undefined;
let completionProvider: BloodCompletionProvider | undefined;
let lifecycleQueue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): Promise<void> {
  const next = lifecycleQueue.then(task, task);
  lifecycleQueue = next.catch(() => undefined);
  return next;
}

function getOutputChannel(): vscode.LogOutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, {
      log: true,
    });
  }
  return outputChannel;
}

function getResolvedServerCommand(): ServerCommandResolution {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return resolveServerCommandDetailed(config.get<string>("path"));
}

function getResolvedCommand(): string {
  return getResolvedServerCommand().command;
}

/**
 * Watches Blood source files for the completion index and for the language
 * client's `workspace/didChangeWatchedFiles` notifications.
 *
 * The watcher outlives the language client on purpose: `blood.lsp.enabled`
 * only controls the server, so completion indexing must keep working when the
 * server is disabled or restarting. `vscode-languageclient` only disposes the
 * listeners it registers itself (see `FileSystemWatcherFeature.registerRaw`),
 * so a shared watcher stays valid across client restarts.
 */
function createBloodFileWatcher(): vscode.FileSystemWatcher {
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.blood");
  watcher.onDidChange((uri) => {
    completionProvider?.indexFile(uri.fsPath);
    completionProvider?.scheduleWorkspaceRefresh();
  });
  watcher.onDidCreate((uri) => {
    completionProvider?.indexFile(uri.fsPath);
    completionProvider?.scheduleWorkspaceRefresh();
  });
  watcher.onDidDelete((uri) => {
    completionProvider?.removeFile(uri.fsPath);
    completionProvider?.scheduleWorkspaceRefresh();
  });
  return watcher;
}

function getBloodFileWatcher(): vscode.FileSystemWatcher {
  if (!bloodFileWatcher) {
    bloodFileWatcher = createBloodFileWatcher();
  }
  return bloodFileWatcher;
}

async function stopClient(): Promise<void> {
  const activeClient = client;
  client = undefined;

  if (activeClient) {
    await activeClient.stop().catch(() => undefined);
  }
}

async function showMissingServerError(command: string): Promise<void> {
  const action = await vscode.window.showErrorMessage(
    `Failed to start Blood language server: executable "${command}" was not found. Install Blood or configure "blood.lsp.path".`,
    "Open Settings"
  );
  if (action === "Open Settings") {
    await vscode.commands.executeCommand(
      "workbench.action.openSettings",
      "blood.lsp.path"
    );
  }
}

async function startClient(): Promise<void> {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  if (!config.get<boolean>("enabled", true)) {
    return;
  }

  const channel = getOutputChannel();
  const resolution = getResolvedServerCommand();
  const command = resolution.command;

  // Pre-flight check: `vscode-languageclient` rejects with a string when the
  // spawn fails, so detect the missing executable before starting the client.
  if (!resolution.found) {
    channel.appendLine(
      `Failed to start Blood language server: executable "${command}" was not found.`
    );
    void showMissingServerError(command);
    return;
  }

  const args = normalizeServerArgs(config.get<unknown>("args"));
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  const serverOptions: ServerOptions = {
    command,
    args,
    options: cwd ? { cwd } : undefined,
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: LANGUAGE_ID }],
    synchronize: {
      fileEvents: getBloodFileWatcher(),
    },
    outputChannel: channel,
    revealOutputChannelOn: RevealOutputChannelOn.Never,
  };

  const nextClient = new LanguageClient(
    LANGUAGE_ID,
    OUTPUT_CHANNEL_NAME,
    serverOptions,
    clientOptions
  );

  client = nextClient;
  channel.appendLine(
    `Starting Blood language server: ${command} ${args.join(" ")}`
  );

  try {
    await nextClient.start();
  } catch (err) {
    if (client === nextClient) {
      await stopClient();
    } else {
      await nextClient.stop().catch(() => undefined);
    }

    const message = err instanceof Error ? err.message : String(err);
    channel.appendLine(`Failed to start Blood language server: ${message}`);

    if (isMissingCommandError(err)) {
      void showMissingServerError(command);
    } else {
      void vscode.window.showErrorMessage(
        `Failed to start Blood language server: ${message}`
      );
    }
  }
}

async function restartClient(notifyIfDisabled: boolean): Promise<void> {
  await stopClient();
  completionProvider?.reloadAll(getResolvedCommand());
  const enabled = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<boolean>("enabled", true);
  if (!enabled) {
    if (notifyIfDisabled) {
      void vscode.window.showInformationMessage(
        'Blood language server is disabled ("blood.lsp.enabled" is false).'
      );
    }
    return;
  }
  await startClient();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const channel = getOutputChannel();
  context.subscriptions.push(channel);

  completionProvider = new BloodCompletionProvider(channel);
  completionProvider.reloadAll(getResolvedCommand());
  context.subscriptions.push(completionProvider);

  // Owned by the extension rather than the language client so completion
  // indexing keeps working while the server is disabled or restarting.
  context.subscriptions.push(getBloodFileWatcher());

  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      { scheme: "file", language: LANGUAGE_ID },
      completionProvider,
      ".",
      "@",
      "$",
      "{"
    )
  );

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      completionProvider?.indexDocument(doc);
    })
  );

  const lockWatcher = vscode.workspace.createFileSystemWatcher("**/package.lock");
  const onLockChange = () => completionProvider?.scheduleWorkspaceRefresh();
  lockWatcher.onDidChange(onLockChange);
  lockWatcher.onDidCreate(onLockChange);
  lockWatcher.onDidDelete(onLockChange);
  context.subscriptions.push(lockWatcher);

  context.subscriptions.push(
    vscode.commands.registerCommand("blood.restartServer", () =>
      enqueue(() => restartClient(true))
    )
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration(`${CONFIG_SECTION}.enabled`) ||
        event.affectsConfiguration(`${CONFIG_SECTION}.path`) ||
        event.affectsConfiguration(`${CONFIG_SECTION}.args`)
      ) {
        void enqueue(() => restartClient(false));
      } else if (
        event.affectsConfiguration(
          `${COMPLETION_CONFIG_SECTION}.includeFirstPartyPackages`
        )
      ) {
        completionProvider?.reloadAll(getResolvedCommand());
      }
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      completionProvider?.scheduleWorkspaceRefresh();
    })
  );

  await enqueue(() => startClient());
}

export function deactivate(): Thenable<void> {
  return enqueue(async () => {
    await stopClient();
    // Disposed through `context.subscriptions`; drop the reference so a later
    // activation in the same extension host creates a fresh watcher.
    bloodFileWatcher = undefined;
  });
}
