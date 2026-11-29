import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { EfxExtensionApi } from '../src/extension';
import { EfxFiles } from './EfxFiles';
import { until } from './until';

const extension = vscode.extensions.getExtension<EfxExtensionApi>('op-ted.efx-vscode');

/**
 * Waits until the status bar shows the kind of file of a document in the active editor: the
 * extension keeps the kind of an EFX-2 file only once it has read what the file holds, and decided
 * not to switch it to EFX-1. Only the reading of a .efx file as it opens ever switches its language.
 */
async function kindShownFor(document: vscode.TextDocument): Promise<void> {
  await until(() => vscode.window.activeTextEditor?.document === document && extension?.exports.kindShown !== undefined,
    () => `the status bar shows no kind of file for ${document.uri.toString()}`);
}

suite('What an EFX file holds', () => {
  suiteSetup(() => vscode.extensions.getExtension('op-ted.efx-vscode')?.activate());
  teardown(() => EfxFiles.closeAll());

  test('a .efx file that reads as EFX-2 stays EFX-2', async () => {
    await kindShownFor(await EfxFiles.open('template.efx'));
    assert.equal((await EfxFiles.inLanguage('template.efx', 'efx')).languageId, 'efx');
  });

  test('a .efx file that reads as EFX-1 is switched to EFX-1', async () => {
    await EfxFiles.open('efx1.efx');
    assert.equal((await EfxFiles.inLanguage('efx1.efx', 'efx1')).languageId, 'efx1');
  });

  test('a language chosen afterwards stays while the file is open', async () => {
    await EfxFiles.open('efx1.efx');
    const efx1 = await EfxFiles.inLanguage('efx1.efx', 'efx1');
    const chosen = await vscode.languages.setTextDocumentLanguage(efx1, 'efx');
    // The file is not read again as it opened; the status bar shows its kind once the extension has
    // read it as EFX-2.
    await kindShownFor(chosen);
    assert.equal((await EfxFiles.inLanguage('efx1.efx', 'efx')).languageId, 'efx');
    // VS Code keeps the document after its editor closes: the other tests find it as it was.
    await vscode.languages.setTextDocumentLanguage(chosen, 'efx1');
  });
});
