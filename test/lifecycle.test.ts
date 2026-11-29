import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Worker } from 'node:worker_threads';
import type { EfxReading } from '@op-ted/efx-syntax-highlighter';
import * as vscode from 'vscode';
import { EfxCompletions } from '../src/EfxCompletions';
import { EfxLanguage } from '../src/EfxLanguage';
import { EfxReadings, unlessCancelled } from '../src/EfxReadings';
import { EfxSemanticTokens } from '../src/EfxSemanticTokens';
import { EfxWorker } from '../src/EfxWorker';
import { METHODS, type EfxRequest } from '../src/worker';
import { EfxFiles } from './EfxFiles';
import { until } from './until';

// The parts of the extension, made apart from the one VS Code runs, with a stand-in for the worker or
// for the readings, whose answers a test gives when it chooses: what they do when things change while
// they wait.

/** A request to a stand-in for the worker, with the requests it replaces, and what it answers. */
interface Asked {
  readonly method: string;
  readonly params: { readonly text: string; readonly version?: number; readonly reading?: EfxReading };
  readonly replacing: string | undefined;
  readonly answer: (result: unknown) => void;
  readonly fail: (error: Error) => void;
}

/** A stand-in for the worker, which keeps its requests for the test to answer. */
function standInWorker(asked: Asked[]): EfxWorker {
  return {
    run: (method: string, params: Asked['params'], replacing?: string) =>
      new Promise((answer, fail) => asked.push({ method, params, replacing, answer, fail })),
  } as unknown as EfxWorker;
}

/**
 * Waits until a stand-in for the worker has been asked as many times as given about a text, and
 * gives those requests: a part of the extension made apart also reads the documents already open.
 */
async function askedAbout(asked: Asked[], text: string, count: number): Promise<Asked[]> {
  const about = () => asked.filter(({ params }) => params.text === text);
  await until(() => about().length >= count, () => `the stand-in for the worker was asked ${about().length} times about ${JSON.stringify(text)}, not ${count}`);
  return about();
}

/** A stand-in for the worker thread that EfxWorker starts, which keeps the requests it is given for the test to answer. */
class StandInThread extends EventEmitter {
  readonly requests: EfxRequest[] = [];

  postMessage(request: EfxRequest): void {
    this.requests.push(request);
  }

  /** Answers the request given last, which is the one EfxWorker runs. */
  answer(result: unknown): void {
    this.emit('message', { id: this.requests[this.requests.length - 1].id, result });
  }

  terminate(): Promise<number> {
    return Promise.resolve(0);
  }
}

const NOT_CANCELLED = new vscode.CancellationTokenSource().token;

/** What the worker is asked for the completions of a text. */
type CompletionsParameters = Parameters<typeof METHODS.completions>[0];

/** Closes a document without saving it, as an editor that shows it closes, and waits until VS Code has closed it. */
async function closeDocument(document: vscode.TextDocument): Promise<void> {
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand(document.isUntitled ? 'workbench.action.revertAndCloseActiveEditor'
    : 'workbench.action.closeActiveEditor');
  await until(() => document.isClosed, () => `VS Code did not close ${document.uri.toString()}`);
}

suite('What the extension does when things change while it waits', () => {
  teardown(() => EfxFiles.closeAll());

  test('the tokens for a language chosen away while the kind of file is told are not asked of the worker', async () => {
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: '{ND-Root} text\n' });
    let tell: (reading: EfxReading) => void = () => undefined;
    const readings = {
      readingOf: (_: vscode.TextDocument, language: EfxLanguage) => (language.version === 1
        ? Promise.resolve({ version: 1, kind: 'template' })
        : new Promise<EfxReading>((resolve) => { tell = resolve; })),
      knownReadingOf: (_: vscode.TextDocument, language: EfxLanguage) => ({ version: language.version, kind: 'template' }),
    } as unknown as EfxReadings;
    const asked: Asked[] = [];
    const provider = new EfxSemanticTokens(readings, standInWorker(asked));
    const asEfx2 = provider.provideDocumentSemanticTokens(document, NOT_CANCELLED);
    const efx1 = await vscode.languages.setTextDocumentLanguage(document, 'efx1');
    void provider.provideDocumentSemanticTokens(efx1, NOT_CANCELLED);
    await askedAbout(asked, document.getText(), 1);
    tell({ version: 2, kind: 'template' });
    await assert.rejects(asEfx2, vscode.CancellationError);
    // Only the tokens of EFX-1: those of EFX-2 would have replaced them in the worker.
    assert.deepEqual(asked.map(({ params }) => params.reading?.version), [1]);
  });

  test('the tokens of a document closed while its kind of file is told are not asked of the worker', async () => {
    // A document that closes with its text as it was, as a file does, so that only its closing tells:
    // a stand-in, as VS Code closes a file's document when it chooses.
    const text = 'WITH ND-Root DISPLAY a document that closes;\n';
    const document = {
      uri: vscode.Uri.file(path.join(os.tmpdir(), 'closing.efx')), version: 1, languageId: 'efx', isClosed: false, getText: () => text,
    } as unknown as vscode.TextDocument & { isClosed: boolean };
    let tell: (reading: EfxReading) => void = () => undefined;
    const readings = {
      readingOf: () => new Promise<EfxReading>((resolve) => { tell = resolve; }),
      knownReadingOf: () => ({ version: 2, kind: 'template' }),
    } as unknown as EfxReadings;
    const asked: Asked[] = [];
    const tokens = new EfxSemanticTokens(readings, standInWorker(asked)).provideDocumentSemanticTokens(document, NOT_CANCELLED);
    document.isClosed = true;
    tell({ version: 2, kind: 'template' });
    await assert.rejects(tokens, vscode.CancellationError);
    assert.equal(asked.filter(({ params }) => params.text === text).length, 0);
  });

  test('a request for the kind of file of a document closed meanwhile is cancelled, and asks no more', async () => {
    const text = 'WITH ND-Root DISPLAY another document that closes;\n';
    const asked: Asked[] = [];
    const readings = new EfxReadings(standInWorker(asked));
    try {
      const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
      const reading = readings.readingOf(document, EfxLanguage.EFX_2);
      const [telling] = await askedAbout(asked, text, 1);
      await closeDocument(document);
      telling.answer({ version: 2, kind: 'rules' });
      await assert.rejects(reading, vscode.CancellationError);
      await assert.rejects(readings.readingOf(document, EfxLanguage.EFX_2), vscode.CancellationError);
      assert.equal(asked.filter(({ params }) => params.text === text).length, 1);
    } finally {
      readings.dispose();
    }
  });

  test('a .efx file is read once as it opens, in both versions, and its tokens as the kind it holds', async () => {
    const text = '--- STAGE 1a ---\nWITH ND-Root ASSERT BT-01-notice is present AS ERROR R-000-001 FOR BT-01-notice IN *;\n';
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'efx-vscode-')), 'opened.efx');
    fs.writeFileSync(file, text);
    const asked: Asked[] = [];
    const worker = standInWorker(asked);
    const readings = new EfxReadings(worker);
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      // Opening the file alone asks for its reading.
      (await askedAbout(asked, text, 1))[0].answer({ version: 2, kind: 'rules' });
      const tokens = new EfxSemanticTokens(readings, worker).provideDocumentSemanticTokens(document, NOT_CANCELLED);
      (await askedAbout(asked, text, 2))[1].answer(new Uint32Array(0));
      await tokens;
      assert.deepEqual(asked.filter(({ params }) => params.text === text).map(({ method, params }) => [method, params.version, params.reading]),
        [['reading', undefined, undefined], ['semanticTokens', undefined, { version: 2, kind: 'rules' }]]);
    } finally {
      readings.dispose();
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });

  test('a language chosen for a .efx file while the worker tells what it holds stays', async () => {
    // EFX-2, which the extension that VS Code runs keeps; the stand-in tells EFX-1 once the language is chosen.
    const text = 'WITH ND-Root DISPLAY a file whose language is chosen;\n';
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'efx-vscode-')), 'chosen.efx');
    fs.writeFileSync(file, text);
    const asked: Asked[] = [];
    const readings = new EfxReadings(standInWorker(asked));
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const [opening] = await askedAbout(asked, text, 1);
      const chosen = await vscode.languages.setTextDocumentLanguage(document, 'plaintext');
      // A request for the document's reading as EFX-2 waits for the reading as it opens, and ends,
      // as the document is no longer EFX-2, once the extension has dealt with that reading's answer:
      // a switch of language would have started by then.
      const dealtWith = readings.readingOf(document, EfxLanguage.EFX_2);
      opening.answer({ version: 1, kind: 'template' });
      await assert.rejects(dealtWith, vscode.CancellationError);
      assert.equal(chosen.languageId, 'plaintext');
      assert.equal(vscode.workspace.textDocuments.find(({ uri }) => uri.fsPath === file)?.languageId, 'plaintext');
    } finally {
      readings.dispose();
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });

  test('a .efx file whose reading fails as it opens is read again, in both versions, when it is next needed', async () => {
    const text = 'WITH ND-Root DISPLAY a file whose reading fails;\n';
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'efx-vscode-')), 'failing.efx');
    fs.writeFileSync(file, text);
    const asked: Asked[] = [];
    const readings = new EfxReadings(standInWorker(asked));
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      // A request made while the reading as it opens runs shares its failure.
      const failing = readings.readingOf(document, EfxLanguage.EFX_2);
      (await askedAbout(asked, text, 1))[0].fail(new Error('The EFX worker stopped'));
      await assert.rejects(failing, /The EFX worker stopped/);
      // The next request, once the failure is known.
      const reading = readings.readingOf(document, EfxLanguage.EFX_2);
      const about = await askedAbout(asked, text, 2);
      about[1].answer({ version: 2, kind: 'rules' });
      assert.deepEqual(await reading, { version: 2, kind: 'rules' });
      assert.deepEqual(about.map(({ method, params }) => [method, params.version]), [['reading', undefined], ['reading', undefined]]);
    } finally {
      readings.dispose();
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });

  test('the worker runs the newest of the requests that wait for the same, and cancels the older ones', async () => {
    const thread = new StandInThread();
    const worker = new EfxWorker(() => thread as unknown as Worker);
    try {
      const reading: EfxReading = { version: 2, kind: 'rules' };
      const tokensOf = (text: string) => worker.run('semanticTokens', { text, reading }, 'a document');
      const first = tokensOf('first');
      const between = [tokensOf('second'), tokensOf('third')];
      const newest = tokensOf('newest');
      for (const older of between) {
        await assert.rejects(older, vscode.CancellationError);
      }
      // The first one runs on, as it cannot be stopped, and its answer is given; the newest runs next.
      thread.answer(new Uint32Array([1]));
      assert.deepEqual(await first, new Uint32Array([1]));
      thread.answer(new Uint32Array([4]));
      assert.deepEqual(await newest, new Uint32Array([4]));
      assert.deepEqual(thread.requests.map(({ params }) => params.text), ['first', 'newest']);
      assert.equal(worker.runsOf('semanticTokens'), 2);
    } finally {
      worker.dispose();
    }
  });

  test('the tokens of a version that an edit replaces while the worker reads them are dropped', async () => {
    const text = 'WITH ND-Root DISPLAY a document edited while its tokens are read;\n';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    try {
      const readings = {
        readingOf: () => Promise.resolve({ version: 2, kind: 'template' }),
        knownReadingOf: () => ({ version: 2, kind: 'template' }),
      } as unknown as EfxReadings;
      const asked: Asked[] = [];
      const tokens = new EfxSemanticTokens(readings, standInWorker(asked)).provideDocumentSemanticTokens(document, NOT_CANCELLED);
      const [reading] = await askedAbout(asked, text, 1);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(document.uri, new vscode.Position(0, 0), '// A change\n');
      await vscode.workspace.applyEdit(edit);
      reading.answer(new Uint32Array(0));
      await assert.rejects(tokens, vscode.CancellationError);
    } finally {
      await closeDocument(document);
    }
  });

  test('the tokens of a kind of file chosen away while the worker reads them are dropped', async () => {
    const text = 'WITH ND-Root DISPLAY a document read as another kind meanwhile;\n';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    const asked: Asked[] = [];
    const worker = standInWorker(asked);
    const readings = new EfxReadings(worker);
    try {
      readings.choose(document, 'rules');
      const asRules = new EfxSemanticTokens(readings, worker).provideDocumentSemanticTokens(document, NOT_CANCELLED);
      const [reading] = await askedAbout(asked, text, 1);
      readings.choose(document, 'template');
      reading.answer(new Uint32Array(0));
      await assert.rejects(asRules, vscode.CancellationError);
      assert.deepEqual(asked.filter(({ params }) => params.text === text).map(({ method, params }) => [method, params.reading]),
        [['semanticTokens', { version: 2, kind: 'rules' }]]);
    } finally {
      readings.dispose();
      await closeDocument(document);
    }
  });

  // What the extension host does with the semantic tokens that the worker builds: it hands VS Code
  // the worker's very numbers, with no conversion, as a copy, so that the answer it keeps for the
  // next request stays whole; and it sends the worker the document's text once for its version.
  // VS Code's documents cannot be watched, as they are frozen, and the extension refuses a stand-in
  // for one, so the test counts the texts sent to the worker, not each reading of the text. It does not
  // show how long the host takes to copy the text and the numbers, nor how long VS Code takes to
  // carry them to the window: only a clock could tell, and then on one machine only.
  test('the tokens handed to VS Code are the worker\'s numbers, copied, from one text sent per version of a document', async () => {
    const text = 'WITH ND-Root DISPLAY a document whose tokens are handed on;\n';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    try {
      const readings = {
        readingOf: () => Promise.resolve({ version: 2, kind: 'template' }),
        knownReadingOf: () => ({ version: 2, kind: 'template' }),
      } as unknown as EfxReadings;
      const asked: Asked[] = [];
      const provider = new EfxSemanticTokens(readings, standInWorker(asked));
      const numbers = Uint32Array.from([0, 0, 4, 1, 0, 0, 5, 7, 2, 0]);
      const first = provider.provideDocumentSemanticTokens(document, NOT_CANCELLED);
      const [request] = await askedAbout(asked, text, 1);
      request.answer(numbers);
      const handed = (await first).data;
      assert.deepEqual([handed.constructor, [...handed]], [Uint32Array, [...numbers]]);
      assert.notEqual(handed.buffer, numbers.buffer);
      // VS Code may change what it is given: asked again for the same version, the host gives the
      // worker's numbers again, from the answer it kept, and sends no text.
      handed.fill(9);
      assert.deepEqual([...(await provider.provideDocumentSemanticTokens(document, NOT_CANCELLED)).data], [...numbers]);
      assert.deepEqual(asked.map(({ method, params }) => [method, params.text]), [['semanticTokens', text]]);
    } finally {
      await closeDocument(document);
    }
  });

  test('the completions ask the worker for the text, the offset and the kind, and give VS Code\'s items', async () => {
    const text = 'WITH ND-Root COMPUTE co';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    try {
      const readings = {
        readingOf: () => Promise.resolve({ version: 2, kind: 'rules' }),
        knownReadingOf: () => ({ version: 2, kind: 'rules' }),
      } as unknown as EfxReadings;
      const asked: Asked[] = [];
      const completions = new EfxCompletions(readings, standInWorker(asked))
        .provideCompletionItems(document, document.positionAt(text.length), NOT_CANCELLED);
      const [request] = await askedAbout(asked, text, 1);
      assert.deepEqual([request.method, request.params, request.replacing],
        ['completions', { text, position: text.length, asked: text.length, kind: 'rules' }, `${document.uri.toString()} completions`]);
      // An item of each kind; a function whose name holds a $, which a snippet must not read as a placeholder.
      request.answer({ from: 21, items: [
        { label: 'a$b', kind: 'function', type: 'NUMBER', signatures: ['a$b(x NUMBER, y TEXT) -> NUMBER', 'a$b(x NUMBER) -> NUMBER'],
          insert: 'a$b(${x}, ${y})' },
        { label: 'and', kind: 'keyword', insert: 'and' },
        { label: 'rawValue', kind: 'property', type: 'TEXT', insert: 'rawValue' },
        { label: 'BT-01-notice', kind: 'field', insert: 'BT-01-notice' },
        { label: 'ND-Lot', kind: 'node', type: 'Lot', insert: 'ND-Lot' },
        { label: '$x', kind: 'variable', insert: '$x' },
      ] });
      const { items } = await completions;
      const { Function, Keyword, Property, Field, Module, Variable } = vscode.CompletionItemKind;
      assert.deepEqual(items.map(({ label, kind, detail }) => [label, kind, detail]), [['a$b', Function, 'NUMBER'],
        ['and', Keyword, undefined], ['rawValue', Property, 'TEXT'], ['BT-01-notice', Field, 'field'], ['ND-Lot', Module, 'Lot'],
        ['$x', Variable, undefined]]);
      const [call] = items;
      assert.ok(call.insertText instanceof vscode.SnippetString);
      assert.equal(call.insertText.value, 'a\\$b(${1:x}, ${2:y})');
      assert.equal((call.documentation as vscode.MarkdownString).value,
        '\n```efx\na$b(x NUMBER, y TEXT) -> NUMBER\na$b(x NUMBER) -> NUMBER\n```\n');
      assert.deepEqual(items.slice(1).map(({ insertText }) => insertText), ['and', 'rawValue', 'BT-01-notice', 'ND-Lot', '$x']);
      for (const { range } of items) {
        assert.deepEqual(range, new vscode.Range(0, 21, 0, 23));
      }
    } finally {
      await closeDocument(document);
    }
  });

  /**
   * A provider of completions on stand-ins, asked where ‸ marks a new template that holds a text: in an
   * editor that shows it, with the focus, its cursor there, as VS Code's suggestions ask; or, where no
   * editor asks, as another extension may, with the document in no editor.
   */
  async function completionsOf(marked: string, editorAsks = true):
    Promise<{ document: vscode.TextDocument; asked: Asked[]; list: Promise<vscode.CompletionList> }> {
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: marked.replace('‸', '') });
    const position = document.positionAt(marked.indexOf('‸'));
    if (editorAsks) {
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = new vscode.Selection(position, position);
    }
    const readings = {
      readingOf: () => Promise.resolve({ version: 2, kind: 'template' }),
      knownReadingOf: () => ({ version: 2, kind: 'template' }),
    } as unknown as EfxReadings;
    const asked: Asked[] = [];
    const list = new EfxCompletions(readings, standInWorker(asked)).provideCompletionItems(document, position, NOT_CANCELLED);
    return { document, asked, list };
  }

  /** Waits until a stand-in for the worker has been asked so many times. */
  async function askedTimes(asked: Asked[], count: number): Promise<void> {
    await until(() => asked.length >= count, () => `the stand-in for the worker was asked ${asked.length} times, not ${count}`);
  }

  /** Answers a request to a stand-in for the worker as the worker does, once it has been asked so many times. */
  async function answerAsTheWorker(asked: Asked[], count: number): Promise<CompletionsParameters> {
    await askedTimes(asked, count);
    const { params, answer } = asked[count - 1];
    answer(METHODS.completions(params as CompletionsParameters));
    return params as CompletionsParameters;
  }

  /** What a list of completions offers: the labels of its items, the ranges they replace, each once, and whether it is complete. */
  async function offeredBy(list: Promise<vscode.CompletionList>): Promise<{ labels: string[]; ranges: vscode.Range[]; complete: boolean }> {
    const { items, isIncomplete } = await list;
    const ranges: vscode.Range[] = [];
    for (const { range } of items as (vscode.CompletionItem & { range: vscode.Range })[]) {
      if (!ranges.some((other) => other.isEqual(range))) {
        ranges.push(range);
      }
    }
    return { labels: items.map(({ label }) => (typeof label === 'string' ? label : label.label)), ranges, complete: !isIncomplete };
  }

  // What VS Code does with an answer that comes once the cursor has moved on: test/completions.test.ts.
  suite('The completions of a document edited while the worker reads them', () => {
    const TEXT = "LET text:$title = 'x';\n--- MAIN ---\nWITH ND-Root DISPLAY ${$ti";
    // What replaces the word $ti, which VS Code asked about.
    const AT_TI = new vscode.Range(2, 23, 2, 26);

    test('are read again at the cursor, as the word is typed on', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT}‸`);
      try {
        await askedTimes(asked, 1);
        await vscode.commands.executeCommand('type', { text: 'tl' });
        await answerAsTheWorker(asked, 1);
        assert.deepEqual(await answerAsTheWorker(asked, 2),
          { text: `${TEXT}tl`, position: TEXT.length + 2, asked: TEXT.length, kind: 'template' });
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 2]);
      } finally {
        await closeDocument(document);
      }
    });

    test('are read again for as long as the document changes, also as it is rubbed out to where it was asked', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT}‸`);
      try {
        await askedTimes(asked, 1);
        await vscode.commands.executeCommand('type', { text: 'tl' });
        await answerAsTheWorker(asked, 1);
        await askedTimes(asked, 2);
        for (const _ of 'tl') {
          await vscode.commands.executeCommand('deleteLeft');
        }
        await answerAsTheWorker(asked, 2);
        assert.deepEqual(await answerAsTheWorker(asked, 3), { text: TEXT, position: TEXT.length, asked: TEXT.length, kind: 'template' });
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 3]);
      } finally {
        await closeDocument(document);
      }
    });

    test('are read again with a declaration renamed meanwhile, the cursor where it was', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT}‸`);
      try {
        await askedTimes(asked, 1);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 10, 0, 15), 'tints');
        await vscode.workspace.applyEdit(edit);
        await answerAsTheWorker(asked, 1);
        await answerAsTheWorker(asked, 2);
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$tints') && !labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 2]);
      } finally {
        await closeDocument(document);
      }
    });

    // VS Code goes on with its request while the arrow keys move the cursor in the word; here, the test moves it.
    test('are read again where the cursor has moved meanwhile, in the word asked about', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT.slice(0, -1)}‸i`);
      try {
        await askedTimes(asked, 1);
        const editor = vscode.window.activeTextEditor as vscode.TextEditor;
        editor.selection = new vscode.Selection(2, 26, 2, 26);
        await answerAsTheWorker(asked, 1);
        assert.deepEqual(await answerAsTheWorker(asked, 2),
          { text: TEXT, position: TEXT.length, asked: TEXT.length - 1, kind: 'template' });
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[new vscode.Range(2, 23, 2, 25)], true, 2]);
      } finally {
        await closeDocument(document);
      }
    });

    // As Ctrl+Space where no word is: the worker offers what is asked for, in template text too.
    test('are read again as asked for where they were, as a word is typed there', async () => {
      const text = '--- MAIN ---\nWITH ND-Root WHEN BT-01-notice is present DISPLAY yes ';
      const { document, asked, list } = await completionsOf(`${text}‸`);
      try {
        await askedTimes(asked, 1);
        await vscode.commands.executeCommand('type', { text: 'O' });
        await answerAsTheWorker(asked, 1);
        assert.deepEqual(await answerAsTheWorker(asked, 2), { text: `${text}O`, position: text.length + 1, asked: text.length, kind: 'template' });
        const at = document.positionAt(text.length);
        assert.deepEqual([await offeredBy(list), asked.length],
          [{ labels: ['OTHERWISE', 'WHEN', 'OTHERWISE DISPLAY'], ranges: [new vscode.Range(at, at)], complete: true }, 2]);
      } finally {
        await closeDocument(document);
      }
    });

    // VS Code then asks again at the new word, as it does not with items for the word it asked about.
    test('give nothing once the cursor is in another word', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT}‸`);
      try {
        await askedTimes(asked, 1);
        await vscode.commands.executeCommand('type', { text: 'tle} ${t' });
        await answerAsTheWorker(asked, 1);
        const { text, position } = await answerAsTheWorker(asked, 2);
        assert.equal(text.slice(position - 4, position), ' ${t');
        assert.deepEqual([await offeredBy(list), asked.length], [{ labels: [], ranges: [], complete: true }, 2]);
      } finally {
        await closeDocument(document);
      }
    });

    // VS Code then asks again, or has ended its suggestions; another extension may have asked at the cursor.
    test('are read again at the position asked once the editor has lost the focus, or selects text, or its cursor has gone back or down', async () => {
      const other = await vscode.workspace.openTextDocument({ language: 'efx', content: '' });
      const changes: Record<string, () => Thenable<unknown>> = {
        'the focus lost': () => vscode.commands.executeCommand('type', { text: 'tl' }).then(() => vscode.window.showTextDocument(other)),
        'text selected': () => vscode.commands.executeCommand('type', { text: 'tl' }).then(() => {
          (vscode.window.activeTextEditor as vscode.TextEditor).selection = new vscode.Selection(2, 0, 2, 5);
        }),
        'the cursor gone back': () => vscode.commands.executeCommand('deleteLeft'),
        'the cursor gone down': () => vscode.commands.executeCommand('type', { text: 'tle}\n' }),
      };
      try {
        for (const [name, change] of Object.entries(changes)) {
          const { document, asked, list } = await completionsOf(`${TEXT}‸`);
          try {
            await askedTimes(asked, 1);
            await change();
            await answerAsTheWorker(asked, 1);
            const { text, position, asked: at } = await answerAsTheWorker(asked, 2);
            assert.deepEqual([position, at, text], [document.offsetAt(new vscode.Position(2, 26)), position, document.getText()], name);
            const { labels, ranges, complete } = await offeredBy(list);
            assert.ok(labels.includes('$title'), `${name}: ${labels.join(' ')}`);
            assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 2], name);
          } finally {
            await closeDocument(document);
          }
        }
      } finally {
        await closeDocument(other);
      }
    });

    // As another extension may ask at the cursor: the answer is not dropped.
    test('are given for the position asked once the editor has lost the focus, the document unchanged', async () => {
      const other = await vscode.workspace.openTextDocument({ language: 'efx', content: '' });
      const { document, asked, list } = await completionsOf(`${TEXT}‸`);
      try {
        await askedTimes(asked, 1);
        await vscode.window.showTextDocument(other);
        await answerAsTheWorker(asked, 1);
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 1]);
      } finally {
        await closeDocument(document);
        await closeDocument(other);
      }
    });

    test('are read again at the position asked where no editor asks', async () => {
      const { document, asked, list } = await completionsOf(`${TEXT}‸`, false);
      try {
        await askedTimes(asked, 1);
        const edit = new vscode.WorkspaceEdit();
        edit.insert(document.uri, document.positionAt(TEXT.length), 'tl');
        await vscode.workspace.applyEdit(edit);
        await answerAsTheWorker(asked, 1);
        assert.deepEqual(await answerAsTheWorker(asked, 2), { text: `${TEXT}tl`, position: TEXT.length, asked: TEXT.length, kind: 'template' });
        const { labels, ranges, complete } = await offeredBy(list);
        assert.ok(labels.includes('$title'), labels.join(' '));
        assert.deepEqual([ranges, complete, asked.length], [[AT_TI], true, 2]);
      } finally {
        await closeDocument(document);
      }
    });
  });

  test('the completions of a kind of file chosen away while the worker reads them are dropped', async () => {
    const text = 'WITH ND-Root COMPUTE co';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    try {
      let kind = 'rules';
      const readings = {
        readingOf: () => Promise.resolve({ version: 2, kind }),
        knownReadingOf: () => ({ version: 2, kind }),
      } as unknown as EfxReadings;
      const asked: Asked[] = [];
      const completions = new EfxCompletions(readings, standInWorker(asked))
        .provideCompletionItems(document, document.positionAt(text.length), NOT_CANCELLED);
      const [request] = await askedAbout(asked, text, 1);
      kind = 'template';
      request.answer({ from: 21, items: [{ label: 'count', kind: 'keyword', insert: 'count' }] });
      await assert.rejects(completions, vscode.CancellationError);
    } finally {
      await closeDocument(document);
    }
  });

  test('a request that VS Code no longer waits for when it comes starts no work', async () => {
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: 'WITH ND-Root COMPUTE co' });
    try {
      let readings = 0;
      const readingsStandIn = {
        readingOf: () => {
          readings += 1;
          return Promise.reject(new Error('The reading failed'));
        },
        knownReadingOf: () => undefined,
      } as unknown as EfxReadings;
      const asked: Asked[] = [];
      const cancelled = new vscode.CancellationTokenSource();
      cancelled.cancel();
      await assert.rejects(new EfxCompletions(readingsStandIn, standInWorker(asked))
        .provideCompletionItems(document, document.positionAt(23), cancelled.token), vscode.CancellationError);
      await assert.rejects(new EfxSemanticTokens(readingsStandIn, standInWorker(asked))
        .provideDocumentSemanticTokens(document, cancelled.token), vscode.CancellationError);
      assert.deepEqual([readings, asked.length], [0, 0]);
    } finally {
      await closeDocument(document);
    }
  });

  test('an answer that fails once VS Code no longer waits for it leaves no failure unhandled', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const cancelled = new vscode.CancellationTokenSource();
      cancelled.cancel();
      await assert.rejects(unlessCancelled(Promise.reject(new Error('The reading failed')), cancelled.token), vscode.CancellationError);
      // Node tells of a rejection that nothing handles once the work of the current turn of its event
      // loop is done: after one more turn, it would have.
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off('unhandledRejection', listener);
    }
    assert.deepEqual(unhandled, []);
  });

  // VS Code asks while typing only after a character of a word (completions.test.ts).
  test('the worker takes the completions as asked for where no word ends at the cursor, and as typed where one does', () => {
    const at = (text: string) => METHODS.completions({ text, position: text.length, asked: text.length, kind: 'template' });
    const line = '--- MAIN ---\nWITH ND-Root WHEN BT-01-notice is present DISPLAY yes';
    assert.deepEqual(at(`${line} `)?.items.map(({ label }) => label), ['OTHERWISE', 'WHEN', 'OTHERWISE DISPLAY']);
    assert.equal(at(`${line} O`), null);
    assert.ok(at('--- MAIN ---\nWITH ND-Root DISPLAY ${')?.items.some(({ label }) => label === 'count'));
    assert.ok(at('--- MAIN ---\nWITH ND-Root DISPLAY ${co')?.items.some(({ label }) => label === 'count'));
    // Behind a word of twenty thousand characters, and at its end.
    const long = 'a'.repeat(20_000);
    assert.ok(at(`// ${long}\n--- MAIN ---\nWITH ND-Root DISPLAY \${co`)?.items.some(({ label }) => label === 'count'));
    assert.equal(at(`--- MAIN ---\nWITH ND-Root WHEN BT-01-notice is present DISPLAY ${long}`), null);
  });

  test('once disposed, the readings and the worker take no more work', async () => {
    const asked: Asked[] = [];
    const readings = new EfxReadings(standInWorker(asked));
    readings.dispose();
    const text = 'WITH ND-Root DISPLAY a text read once disposed;\n';
    const document = await vscode.workspace.openTextDocument({ language: 'efx', content: text });
    await assert.rejects(readings.readingOf(document, EfxLanguage.EFX_2), vscode.CancellationError);
    assert.equal(asked.filter(({ params }) => params.text === text).length, 0);
    const worker = new EfxWorker();
    worker.dispose();
    await assert.rejects(worker.run('reading', { text: '' }), vscode.CancellationError);
    assert.equal(worker.runsOf('reading'), 0);
  });
});
