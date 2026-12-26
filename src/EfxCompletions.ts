import type { EfxCompletionItem, EfxCompletionKind } from '@op-ted/efx-syntax-highlighter';
import * as vscode from 'vscode';
import { EfxLanguage } from './EfxLanguage';
import { checkNotCancelled, checkStillReads, unlessCancelled, type EfxReadings } from './EfxReadings';
import type { EfxWorker } from './EfxWorker';

/** The kind of VS Code's item for each kind of the highlighter's, which picks its icon. */
const KINDS: Readonly<Record<EfxCompletionKind, vscode.CompletionItemKind>> = {
  keyword: vscode.CompletionItemKind.Keyword,
  function: vscode.CompletionItemKind.Function,
  property: vscode.CompletionItemKind.Property,
  field: vscode.CompletionItemKind.Field,
  node: vscode.CompletionItemKind.Module,
  variable: vscode.CompletionItemKind.Variable,
};

/**
 * The completions of an EFX-2 document: what the highlighter offers at the cursor (efxCompletions),
 * read as the kind of file the document holds (EfxReadings), in the worker (EfxWorker), as VS Code's
 * items: each with the icon of its kind and its type, a function as a snippet whose parameters are
 * placeholders to fill in, with its signatures in the documentation. The items replace the word before
 * the cursor, with the `#` before it where they start with one, as the names of the parts of the header
 * section (`#HEADING`).
 *
 * VS Code asks at the cursor of an editor and, while the word there is typed on, goes on with its
 * request, filtering the answer by what is typed. Once the cursor is in another word, it asks again
 * there, but only the providers that have given nothing; and it asks nothing again for a change
 * elsewhere in the text. So an answer is for the text as it is when it is given, at the cursor as
 * it is then: where the document has changed, or the cursor has moved, by the time the worker
 * answers, the worker reads the document again, at the cursor, for as long as they change
 * meanwhile; and where the word before the cursor then starts after the position asked, it is
 * another word, and there is nothing to give, so that VS Code asks again there.
 *
 * VS Code does not tell who asks. A request at the cursor of the editor that has the focus and
 * shows the document is taken as one of its suggestions, whose cursor the answer follows, while it
 * stays on the line, at or after the position asked, the editor keeping the focus and selecting
 * nothing; otherwise VS Code has ended the suggestions, or asks again, and the answer is for the
 * position asked. Any other request, as of another extension, is answered for the position asked.
 * So another extension that asks at the cursor gets nothing where the cursor moves into another
 * word while the worker reads.
 *
 * An answer for a language or a kind of file chosen away meanwhile, for a document that VS Code no
 * longer holds, or that VS Code no longer waits for, is dropped. EFX-1 has no completions.
 */
export class EfxCompletions implements vscode.CompletionItemProvider {
  constructor(private readonly readings: EfxReadings, private readonly worker: EfxWorker) {}

  async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken):
    Promise<vscode.CompletionList> {
    checkNotCancelled(token);
    const language = EfxLanguage.EFX_2;
    const editor = EfxCompletions.#editorAt(document, position);
    const reading = await unlessCancelled(this.readings.readingOf(document, language), token);
    checkStillReads(this.readings, document, language, reading);
    for (;;) {
      checkNotCancelled(token);
      const place = EfxCompletions.#placeToRead(editor, position);
      // The text as it is, the offset of the place in it, and that of the position asked, which tells the worker whether the completions were asked for.
      const [text, version, at, asked] = [document.getText(), document.version, document.offsetAt(place), document.offsetAt(position)];
      const offered = await unlessCancelled(this.worker.run('completions', { text, position: at, asked, kind: reading.kind as 'template' | 'rules' },
        `${document.uri.toString()} completions`), token);
      checkStillReads(this.readings, document, language, reading);
      if (document.version === version && EfxCompletions.#placeToRead(editor, position).isEqual(place)) {
        // The word before the place, which the items replace up to the position asked, is on its line; one that starts after the position is another.
        return new vscode.CompletionList(offered === null || offered.from > asked ? [] : offered.items.map((item) =>
          EfxCompletions.#itemOf(item, new vscode.Range(document.positionAt(offered.from), position))));
      }
    }
  }

  /** The editor that has the focus and shows the document, if its cursor is at the position asked, with nothing selected. */
  static #editorAt(document: vscode.TextDocument, position: vscode.Position): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    return editor?.document === document && editor.selection.isEmpty && editor.selection.active.isEqual(position) ? editor : undefined;
  }

  /**
   * Where the worker reads: at the cursor of the editor whose suggestions ask, while the editor keeps
   * the focus and selects nothing, and the cursor is on the line asked, at or after the position; at
   * the position otherwise.
   */
  static #placeToRead(editor: vscode.TextEditor | undefined, position: vscode.Position): vscode.Position {
    const cursor = editor !== undefined && vscode.window.activeTextEditor === editor && editor.selection.isEmpty ? editor.selection.active : undefined;
    return cursor !== undefined && cursor.line === position.line && !cursor.isBefore(position) ? cursor : position;
  }

  /** VS Code's item for one of the highlighter's: a field or node without a type shows what it is, as the editor of the highlighter does. */
  static #itemOf({ label, kind, type, signatures, insert }: EfxCompletionItem, range: vscode.Range): vscode.CompletionItem {
    const item = new vscode.CompletionItem(label, KINDS[kind]);
    item.range = range;
    item.detail = kind === 'field' || kind === 'node' ? type ?? kind : type;
    if (signatures !== undefined) {
      item.documentation = new vscode.MarkdownString().appendCodeblock(signatures.join('\n'), EfxLanguage.EFX_2.id);
    }
    item.insertText = kind === 'function' ? EfxCompletions.#snippetOf(insert) : insert;
    return item;
  }

  /** A call as the highlighter writes it, its fields as CodeMirror's snippets write them, `count(${sequence})`, as VS Code's snippet, its fields placeholders. */
  static #snippetOf(insert: string): vscode.SnippetString {
    const snippet = new vscode.SnippetString();
    let end = 0;
    for (const { index, 0: field, 1: name } of insert.matchAll(/\$\{([^}]*)\}/g)) {
      snippet.appendText(insert.slice(end, index)).appendPlaceholder(name);
      end = index + field.length;
    }
    return snippet.appendText(insert.slice(end));
  }
}
