import * as assert from 'node:assert/strict';
import { efxWordPattern } from '@op-ted/efx-syntax-highlighter';
import * as vscode from 'vscode';
import { EfxEditor } from './EfxEditor';
import { EfxFiles } from './EfxFiles';
import { until } from './until';

const extension = vscode.extensions.getExtension('op-ted.efx-vscode');

// The kinds of item of the extension's completions: VS Code adds the words of the document to them, as text.
const EFX_KINDS = [vscode.CompletionItemKind.Keyword, vscode.CompletionItemKind.Function, vscode.CompletionItemKind.Property,
  vscode.CompletionItemKind.Field, vscode.CompletionItemKind.Module, vscode.CompletionItemKind.Variable];

// How long a test that types, and waits for VS Code to ask as it types, may take.
const TYPING_TIMEOUT = 60_000;

/** The documents a test makes, which it closes. */
const made: vscode.TextDocument[] = [];

/**
 * The completions of the extension that VS Code asks for, as Ctrl+Space does, where ‸ marks a new
 * document of a language that holds a text; with VS Code's own suggestions of the words of the file
 * too (all).
 */
async function completionsAt(marked: string, language = 'efx', all = false): Promise<vscode.CompletionItem[]> {
  const document = await vscode.workspace.openTextDocument({ language, content: marked.replace('‸', '') });
  made.push(document);
  const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider',
    document.uri, document.positionAt(marked.indexOf('‸')));
  return all ? list.items : list.items.filter(({ kind }) => kind !== undefined && EFX_KINDS.includes(kind));
}

/** The labels of some items, as text. */
const labelsOf = (items: vscode.CompletionItem[]) => items.map(({ label }) => (typeof label === 'string' ? label : label.label));

/** The item of a label. */
function itemOf(items: vscode.CompletionItem[], label: string): vscode.CompletionItem {
  const item = items.find((candidate) => candidate.label === label);
  assert.ok(item, `no item ${label} in ${labelsOf(items).join(' ')}`);
  return item;
}

suite('Completions', () => {
  suiteSetup(() => extension?.activate());
  teardown(async () => {
    for (const document of made.splice(0)) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    await EfxFiles.closeAll();
  });

  test('when asked for at the start of an expression, offer its functions and words', async () => {
    const items = await completionsAt('--- MAIN ---\nWITH ND-Root DISPLAY ${‸};\n');
    assert.equal(itemOf(items, 'count').kind, vscode.CompletionItemKind.Function);
    assert.equal(itemOf(items, 'TRUE').kind, vscode.CompletionItemKind.Keyword);
  });

  test('offer a function as a call whose parameters are placeholders, with its signatures', async () => {
    const text = '--- MAIN ---\nWITH ND-Root DISPLAY ${co‸};\n';
    const count = itemOf(await completionsAt(text), 'count');
    assert.ok(count.insertText instanceof vscode.SnippetString);
    assert.equal(count.insertText.value, 'count(${1:sequence})');
    assert.equal(count.detail, 'NUMBER');
    assert.ok(count.documentation instanceof vscode.MarkdownString);
    assert.ok(count.documentation.value.includes('count(sequence TEXT_SEQUENCE) -> NUMBER'));
    // The call replaces the word typed, `co`.
    assert.deepEqual(count.range, new vscode.Range(1, 23, 1, 25));
  });

  test('offer the variables, which replace the word with its $', async () => {
    const text = "LET text:$title = 'x';\n--- MAIN ---\nWITH ND-Root DISPLAY ${$ti‸};\n";
    const title = itemOf(await completionsAt(text), '$title');
    assert.equal(title.kind, vscode.CompletionItemKind.Variable);
    assert.equal(title.insertText, '$title');
    assert.deepEqual(title.range, new vscode.Range(2, 23, 2, 26));
  });

  test('offer what the kind of file takes: the words of a rule in rules, of a template line in a template', async () => {
    const rules = labelsOf(await completionsAt('--- STAGE 1a ---\nWITH ND-Root ‸\n'));
    assert.ok(rules.includes('ASSERT') && !rules.includes('DISPLAY'), rules.join(' '));
    const template = labelsOf(await completionsAt('--- MAIN ---\nWITH ND-Root ‸\n'));
    assert.ok(template.includes('DISPLAY') && !template.includes('ASSERT'), template.join(' '));
  });

  // The worker takes a request where a word ends at the cursor as made while typing: in template text,
  // it offers nothing there, even when asked for with Ctrl+Space.
  // VS Code's own suggestions of the words of the file still come, as in any file.
  test('offer nothing of EFX while a word of template text is typed, and the words that end the text where none is', async () => {
    const line = 'WITH ND-Root WHEN BT-01-notice is present DISPLAY yes';
    assert.deepEqual(await completionsAt(`--- MAIN ---\n${line} O‸\n`), []);
    const words = await completionsAt(`--- MAIN ---\nWITH ND-Root DISPLAY Buyer;\n${line} B‸\n`, 'efx', true);
    assert.deepEqual(words.filter(({ kind }) => kind !== vscode.CompletionItemKind.Text), []);
    assert.ok(labelsOf(words).includes('Buyer'), labelsOf(words).join(' '));
    const asked = labelsOf(await completionsAt(`--- MAIN ---\n${line} ‸\n`));
    assert.ok(asked.includes('OTHERWISE') && asked.includes('WHEN'), asked.join(' '));
  });

  // What the worker relies on to tell Ctrl+Space from typing, checked against VS Code itself: a
  // provider that notes the text before the cursor at each request, while words are typed, rubbed out
  // to nothing, and typed again. At the first character of each word's name (after the `$` of a
  // variable), where no list is open, VS Code asks: the test waits for that request before it types
  // on, and does not wait otherwise. It shows that VS Code asks there, and that every request VS Code
  // makes has a word before the cursor. It does not show that VS Code, given time, would never ask
  // after a sign or a word rubbed out: VS Code gives no sign that it has decided not to ask, and the
  // next keystroke cancels a request it has not yet made. That VS Code asks only where a word is at
  // the cursor is its own rule (LineContext.shouldAutoTrigger in its suggest code, the same in 1.101
  // and 1.148).
  test('VS Code asks while typing only after a character of a word', async () => {
    const wordBefore = new RegExp(`(?:${efxWordPattern().source})$`);
    const asked: string[] = [];
    const probe = vscode.languages.registerCompletionItemProvider({ language: 'efx' }, {
      provideCompletionItems(document, position) {
        asked.push(document.getText(new vscode.Range(new vscode.Position(0, 0), position)));
        return [];
      },
    });
    const editor = await EfxEditor.open('');
    try {
      for (const step of [...'WITH ND-Root COMPUTE co', 'deleteLeft', 'deleteLeft', ...' $ti', 'deleteLeft', 'deleteLeft', 'deleteLeft',
        ...'(x - 1) + y', 'deleteLeft', 'deleteLeft']) {
        await (step === 'deleteLeft' ? editor.run('deleteLeft') : editor.type(step));
        const before = editor.text.slice(0, editor.cursor);
        const word = wordBefore.exec(before)?.[0] ?? '';
        if (step !== 'deleteLeft' && word.length === (word.startsWith('$') ? 2 : 1)) {
          await until(() => asked.includes(before), () => `VS Code did not ask at ${JSON.stringify(before)}: ${JSON.stringify(asked)}`);
        }
      }
    } finally {
      probe.dispose();
      await editor.close();
    }
    for (const before of asked) {
      assert.ok(wordBefore.test(before), `VS Code asked with no word before the cursor: ${JSON.stringify(before)}`);
    }
  }).timeout(TYPING_TIMEOUT);

  // What the extension relies on when the cursor is in another word by the time the worker answers:
  // it gives nothing, and VS Code asks again at the new word, with no other keystroke. A provider
  // registered by the test keeps its answer at `co` while the word is typed on into another.
  test('VS Code asks again at a word typed while it waited, a provider that has then given nothing', async () => {
    const asked: string[] = [];
    let answer: (list: vscode.CompletionList) => void = () => undefined;
    const probe = vscode.languages.registerCompletionItemProvider({ language: 'efx' }, {
      provideCompletionItems(document, position) {
        const before = document.getText(new vscode.Range(new vscode.Position(0, 0), position));
        asked.push(before);
        return before.endsWith(' co') ? new Promise<vscode.CompletionList>((resolve) => { answer = resolve; }) : [];
      },
    });
    const editor = await EfxEditor.open('WITH ND-Root COMPUTE c');
    try {
      editor.cursor = editor.text.length;
      await editor.type('o');
      await until(() => asked.includes('WITH ND-Root COMPUTE co'), 'VS Code never asked at co');
      await editor.type('unt(t');
      assert.equal(editor.text, 'WITH ND-Root COMPUTE count(t)');
      assert.ok(!asked.includes('WITH ND-Root COMPUTE count(t'), 'VS Code asked at the new word before the answer');
      answer(new vscode.CompletionList([]));
      await until(() => asked.includes('WITH ND-Root COMPUTE count(t'), `VS Code did not ask again at t: ${JSON.stringify(asked)}`);
    } finally {
      probe.dispose();
      await editor.close();
    }
  }).timeout(TYPING_TIMEOUT);

  test('offer current-date-time as a call without parameters, with its signature', async () => {
    const item = itemOf(await completionsAt('--- MAIN ---\nWITH ND-Root DISPLAY ${cur‸};\n'), 'current-date-time');
    assert.equal(item.kind, vscode.CompletionItemKind.Function);
    assert.ok(item.insertText instanceof vscode.SnippetString);
    assert.equal(item.insertText.value, 'current-date-time()');
    assert.equal(item.detail, 'DATE_TIME');
    assert.ok(item.documentation instanceof vscode.MarkdownString);
    assert.ok(item.documentation.value.includes('current-date-time() -> DATE_TIME'));
    assert.deepEqual(item.range, new vscode.Range(1, 23, 1, 26));
  });

  test('offer dateTime after the colon of a field', async () => {
    const item = itemOf(await completionsAt('--- MAIN ---\nWITH ND-Root DISPLAY ${BT-05(a)-notice:‸};\n'), 'dateTime');
    assert.equal(item.kind, vscode.CompletionItemKind.Property);
    assert.equal(item.detail, 'DATE_TIME');
    assert.equal(item.insertText, 'dateTime');
  });

  // The type and the function date-time share their label: where the types are offered, only the type comes.
  test('offer the type date-time wherever the types are offered', async () => {
    for (const text of ['LET ‸', '--- TEMPLATE greet ---\nLET ‸', '--- MAIN ---\nWITH ND-Root, ‸', '--- MAIN ---\nWITH ND-Root DISPLAY ${for ‸',
      '--- MAIN ---\nWITH ND-Root DISPLAY ${every ‸', 'LET text:?f(‸']) {
      const items = await completionsAt(text);
      assert.equal(itemOf(items, 'date').kind, vscode.CompletionItemKind.Keyword, text);
      const dateTimes = items.filter(({ label }) => label === 'date-time');
      assert.deepEqual(dateTimes.map(({ kind, detail, insertText }) => ({ kind, detail, insertText })),
        [{ kind: vscode.CompletionItemKind.Keyword, detail: 'DATE_TIME', insertText: 'date-time' }], text);
    }
  });

  test('offer the function date-time as a call, with its signature', async () => {
    const items = await completionsAt('--- MAIN ---\nWITH ND-Root DISPLAY ${date-ti‸};\n');
    const dateTimes = items.filter(({ label }) => label === 'date-time');
    assert.equal(dateTimes.length, 1);
    const [item] = dateTimes;
    assert.equal(item.kind, vscode.CompletionItemKind.Function);
    assert.ok(item.insertText instanceof vscode.SnippetString);
    assert.equal(item.insertText.value, 'date-time(${1:value})');
    assert.equal(item.detail, 'DATE_TIME');
    assert.ok(item.documentation instanceof vscode.MarkdownString);
    assert.ok(item.documentation.value.includes('date-time(value TEXT) -> DATE_TIME'));
    // The call replaces the word typed, `date-ti`.
    assert.deepEqual(item.range, new vscode.Range(1, 23, 1, 30));
  });

  test('show the signatures of the functions that also take a date-time', async () => {
    for (const [typed, label, signature] of [
      ['yea', 'year', 'year(value DATE_TIME) -> NUMBER'],
      ['add-d', 'add-duration', 'add-duration(dateTime DATE_TIME, duration DURATION) -> DATE_TIME'],
      ['tex', 'text', 'text(value DATE_TIME) -> TEXT'],
    ]) {
      const { documentation } = itemOf(await completionsAt(`--- MAIN ---\nWITH ND-Root DISPLAY \${${typed}‸};\n`), label);
      assert.ok(documentation instanceof vscode.MarkdownString, label);
      assert.ok(documentation.value.includes(signature), documentation.value);
    }
  });

  // The names of the parts of the header section start with a `#`, which is not part of a word: their
  // items replace the word with the `#` before it.
  test('offer the names of the parts of the header, which replace the word with its #', async () => {
    const heading = itemOf(await completionsAt('--- HEADER ---\n#HE‸\n'), '#HEADING');
    assert.equal(heading.kind, vscode.CompletionItemKind.Keyword);
    assert.equal(heading.insertText, '#HEADING');
    assert.deepEqual(heading.range, new vscode.Range(1, 0, 1, 3));
    // Asked for just after the `#`, as with Ctrl+Space, the names come too.
    assert.ok(labelsOf(await completionsAt('--- HEADER ---\n#‸\n')).includes('#PUBLICATION-DATE'));
  });

  // VS Code asks at the first letter after the `#`, and filters the items by what is typed from the `#`.
  // Accepting does nothing before the list shows: the test accepts until the name is written.
  test('write the name of a part of the header typed after its #', async () => {
    const editor = await EfxEditor.open('--- HEADER ---\n');
    try {
      editor.cursor = editor.text.length;
      await editor.type('#HE');
      await until(async () => {
        await editor.run('acceptSelectedSuggestion');
        return editor.text !== '--- HEADER ---\n#HE';
      }, 'VS Code offered nothing to accept after #HE');
      assert.equal(editor.text, '--- HEADER ---\n#HEADING');
    } finally {
      await editor.close();
    }
  }).timeout(TYPING_TIMEOUT);

  test('offer nothing in a comment, nor in EFX-1', async () => {
    assert.deepEqual(await completionsAt('--- MAIN ---\nWITH ND-Root DISPLAY x; // co‸\n'), []);
    assert.deepEqual(await completionsAt('{ND-Root} ${co‸}\n', 'efx1'), []);
  });
});
