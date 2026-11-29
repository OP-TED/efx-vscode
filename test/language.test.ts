import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { efxWordPattern } from '@op-ted/efx-syntax-highlighter';
import * as vscode from 'vscode';
import { EfxEditor } from './EfxEditor';
import { until } from './until';

const extension = vscode.extensions.getExtension('op-ted.efx-vscode');

suite('The EFX language', () => {
  test('is the language of .efx files', async () => {
    const [workspace] = vscode.workspace.workspaceFolders ?? [];
    assert.ok(workspace, 'the tests run without the folder test/workspace');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(workspace.uri, 'template.efx'));
    assert.equal(document.languageId, 'efx');
  });
});

suite('Comments', () => {
  let editor: EfxEditor;
  teardown(() => editor.close());

  test('toggling a line comment puts // before the selected lines, and takes it away again', async () => {
    const text = 'WITH ND-Root DISPLAY #{auxiliary|text|procedure};\n\tWITH BT-21-Procedure DISPLAY ${BT-21-Procedure};';
    editor = await EfxEditor.open(text);
    editor.selectAll();
    await editor.run('editor.action.commentLine');
    assert.equal(
      editor.text,
      '// WITH ND-Root DISPLAY #{auxiliary|text|procedure};\n// \tWITH BT-21-Procedure DISPLAY ${BT-21-Procedure};',
    );
    await editor.run('editor.action.commentLine');
    assert.equal(editor.text, text);
  });
});

suite('Brackets', () => {
  let editor: EfxEditor;
  teardown(() => editor.close());

  // A text with one pair of brackets in it: the first opening bracket, and the first closing bracket after it.
  const PAIRS = [
    { opening: '(', closing: ')', text: 'WITH ND-Root WHEN (BT-01-notice is present) DISPLAY yes;' },
    { opening: '[', closing: ']', text: 'WITH ND-Lot[BT-137-Lot is present] DISPLAY yes;' },
    { opening: '{', closing: '}', text: '1 {ND-Root} #{auxiliary|text|procedure}' },
    { opening: '${', closing: '}', text: 'WITH ND-Root DISPLAY ${BT-01-notice};' },
    { opening: '#{', closing: '}', text: 'WITH ND-Root DISPLAY #{auxiliary|text|procedure};' },
    { opening: '@{', closing: '}', text: 'WITH ND-Organization DISPLAY #{auxiliary|text|website}@{BT-505-Organization};' },
  ];

  for (const { opening, closing, text } of PAIRS) {
    const open = text.indexOf(opening);
    const close = text.indexOf(closing, open + opening.length);

    test(`going to the bracket goes from ${closing} to ${opening} and back`, async () => {
      editor = await EfxEditor.open(text);
      editor.cursor = close;
      await editor.run('editor.action.jumpToBracket');
      assert.equal(editor.cursor, open);
      await editor.run('editor.action.jumpToBracket');
      assert.equal(editor.cursor, close);
    });

    test(`typing ${opening} adds its ${closing}`, async () => {
      editor = await EfxEditor.open('WITH ND-Root DISPLAY ');
      editor.cursor = editor.text.length;
      await editor.type(opening);
      assert.equal(editor.text, `WITH ND-Root DISPLAY ${opening}${closing}`);
      assert.equal(editor.cursor, editor.text.length - closing.length);
    });
  }

  test('going to the bracket from the } of a block in a label block goes to its own ${', async () => {
    const text = "WITH ND-Lot DISPLAY #{field|name|${'BT-21-Lot'}};";
    editor = await EfxEditor.open(text);
    editor.cursor = text.lastIndexOf('}');
    await editor.run('editor.action.jumpToBracket');
    assert.equal(editor.cursor, text.indexOf('#{'));
    editor.cursor = text.lastIndexOf('}') - 1;
    await editor.run('editor.action.jumpToBracket');
    assert.equal(editor.cursor, text.indexOf('${'));
  });
});

suite('Brackets in template text', () => {
  let editor: EfxEditor | undefined;
  teardown(async () => {
    await editor?.close();
    editor = undefined;
  });

  /** The text after a sign is typed where ‸ marks, in a new EFX-2 file. */
  async function typed(marked: string, sign: string): Promise<string> {
    await editor?.close();
    editor = await EfxEditor.open(marked.replace('‸', ''));
    editor.cursor = marked.indexOf('‸');
    await editor.type(sign);
    return editor.text;
  }

  test('a bracket and a block close themselves in template text too, between its words', async () => {
    assert.equal(await typed('WITH ND-Root DISPLAY The ‸ buyer;', '('), 'WITH ND-Root DISPLAY The () buyer;');
    assert.equal(await typed('WITH ND-Root DISPLAY The buyer ‸;', '${'), 'WITH ND-Root DISPLAY The buyer ${};');
    assert.equal(await typed('WITH ND-Root DISPLAY The buyer‸;', '#{'), 'WITH ND-Root DISPLAY The buyer#{};');
  });

  // Go to Bracket leaves out the brackets of strings and comments once VS Code has read the tokens of
  // a line, which it does on its own after the document opens. The line holds, besides the prose,
  // the brackets of an expression and those of a comment at its end. The test waits for the sign that
  // VS Code goes to brackets and has read that line's tokens: from the `)` of the expression it goes
  // to its `(`, and from the `)` of the comment it goes nowhere. Then it checks the brackets of prose,
  // which template text read as a string would leave out too.
  test('going to the bracket of prose goes from ) to ( and back, as in an expression', async () => {
    for (const [text, language] of [['WITH ND-Root DISPLAY ${count(BT-01-notice)} The (buyer) is here; // ( )', 'efx'],
      ['{ND-Root} ${count(BT-01-notice)} The (buyer) is here // ( )', 'efx1']]) {
      const active = await EfxEditor.open(text, language);
      editor = active;
      const at = (bracket: string, after: string) => text.indexOf(bracket, text.indexOf(after));
      const jumpFrom = async (offset: number) => {
        active.cursor = offset;
        await active.run('editor.action.jumpToBracket');
        return active.cursor;
      };
      await until(async () => (await jumpFrom(at(')', 'count('))) === at('(', 'count')
        && (await jumpFrom(at(')', '//'))) === at(')', '//'), `VS Code did not read the tokens of the line in ${language}`);
      assert.equal(await jumpFrom(at(')', 'The (')), at('(', 'The ('), language);
      assert.equal(await jumpFrom(at('(', 'The (')), at(')', 'The ('), language);
      await active.close();
      editor = undefined;
    }
  });
});

// VS Code's own word separators, which EFX takes but for the dash, the dollar, the dot and the hash.
const VS_CODE_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?';

suite('Words', () => {
  const made: vscode.TextDocument[] = [];
  let editor: EfxEditor | undefined;
  teardown(async () => {
    await editor?.close();
    editor = undefined;
    for (const document of made.splice(0)) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  /** The word that Ctrl+D selects at the cursor, where ‸ marks it, in a new file of a language: a double click selects the same. */
  async function selectedAt(marked: string, language = 'efx'): Promise<string> {
    await editor?.close();
    editor = await EfxEditor.open(marked.replace('‸', ''), language);
    editor.cursor = marked.indexOf('‸');
    await editor.run('editor.action.addSelectionToNextFindMatch');
    return editor.selectedText;
  }

  test('a double click selects a name with its dashes and dots, an id or a variable whole, and a field id with a part up to its brackets', async () => {
    for (const language of ['efx', 'efx1']) {
      assert.equal(await selectedAt('${BT-01-no‸tice is present}', language), 'BT-01-notice', language);
      assert.equal(await selectedAt('${count(ND-Ro‸ot)}', language), 'ND-Root', language);
      assert.equal(await selectedAt('${starts-w‸ith(BT-01-notice, "a")}', language), 'starts-with', language);
      assert.equal(await selectedAt('${$ti‸tle}', language), '$title', language);
      assert.equal(await selectedAt('#{code|name|indicator.t‸rue}', language), 'indicator.true', language);
      assert.equal(await selectedAt('${BT-2‸6(m)-Lot}', language), 'BT-26', language);
    }
    assert.equal(await selectedAt('WITH ND-Root DISPLAY #val‸ue;'), '#value');
  });

  test('the word separators of EFX are VS Code\'s, but for the dash, the dollar, the dot and the hash', () => {
    for (const languageId of ['efx', 'efx1']) {
      const separators = vscode.workspace.getConfiguration('editor', { languageId }).get<string>('wordSeparators');
      assert.equal(separators, [...VS_CODE_WORD_SEPARATORS].filter((sign) => !'-$.#'.includes(sign)).join(''), languageId);
    }
  });

  /** The words of a new document of a language that VS Code suggests where ‸ marks, as it reads the document's words with the language's word pattern. */
  async function wordsSuggestedAt(marked: string, language: string): Promise<string[]> {
    const document = await vscode.workspace.openTextDocument({ language, content: marked.replace('‸', '') });
    made.push(document);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider',
      document.uri, document.positionAt(marked.indexOf('‸')));
    return list.items.filter(({ kind }) => kind === vscode.CompletionItemKind.Text)
      .map(({ label }) => (typeof label === 'string' ? label : label.label));
  }

  // In EFX-1, which has no completions, and in a comment of EFX-2, where the extension offers none.
  // The dots of an asset name of a code are of EFX-2 only: the lexer of EFX-1 reads `indicator.true` as two names and a dot.
  test('a word of EFX is a name with its dashes, a field id with its part, or a variable with its $, and in EFX-2 a name with its dots', async () => {
    const words = '${BT-26(m)-Lot} ${starts-with(BT-01-notice)} ${$title} #{code|name|indicator.true}';
    const versions = [
      { language: 'efx1', marked: `{ND-Root} ${words}\n{ND-Root} ‸`, whole: ['indicator', 'true'], parts: [] },
      { language: 'efx', marked: `// ${words}\n// ‸`, whole: ['indicator.true'], parts: ['indicator'] },
    ];
    for (const { language, marked, whole, parts } of versions) {
      const suggested = await wordsSuggestedAt(marked, language);
      for (const word of ['BT-26(m)-Lot', 'starts-with', 'BT-01-notice', '$title', ...whole]) {
        assert.ok(suggested.includes(word), `${language}: ${word} is not one of the words ${suggested.join(' ')}`);
      }
      for (const part of ['BT', '26', 'Lot', 'starts', 'notice', 'title', ...parts]) {
        assert.ok(!suggested.includes(part), `${language}: ${part} is one of the words`);
      }
    }
  });

  test('the word of each version is the highlighter\'s', () => {
    assert.ok(extension, 'the extension is not installed');
    for (const { id, configuration } of extension.packageJSON.contributes.languages as { id: string; configuration: string }[]) {
      const version = id === 'efx1' ? 1 : 2;
      const { wordPattern } = JSON.parse(fs.readFileSync(path.join(extension.extensionPath, configuration), 'utf8'));
      assert.equal(wordPattern, efxWordPattern({ version }).source, id);
    }
  });
});
