// The worker thread of the extension (EfxWorker.ts), which reads EFX texts with the highlighter's
// parser, away from VS Code's extension host: to tell what a text holds, to colour it, and to tell
// what can be written at a position of it. It answers requests one at a time, each a method of
// METHODS with its parameters, by the request's number.

import { parentPort } from 'node:worker_threads';
import { efxCompletions, efxHighlights, efxWordPattern, inferEfx, type EfxCompletionList, type EfxReading } from '@op-ted/efx-syntax-highlighter';
import { encodedTokens } from './EfxTokenKinds';

/** A word of EFX-2 that ends at the end of a text. */
const WORD_BEFORE = new RegExp(`(?:${efxWordPattern().source})$`);

// How far before a position a word that ends there is looked for, as the editor of the highlighter
// looks for it: on its line, within this many characters.
const WORD_REACH = 250;

/** Whether a word of EFX-2 ends at a position of a text. */
function wordEndsAt(text: string, position: number): boolean {
  const before = text.slice(Math.max(0, position - WORD_REACH), position);
  return WORD_BEFORE.test(before.slice(Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'), before.lastIndexOf('\f')) + 1));
}

/** The methods of the worker, each with its parameters and its answer. */
export const METHODS = {
  /** What a text holds (inferEfx): its version of EFX and its kind of file, or only its kind, in a version given. */
  reading({ text, version }: { text: string; version?: 2 }): EfxReading {
    return version === undefined ? inferEfx(text) : inferEfx(text, { version });
  },

  /** The semantic tokens of a text, read in a version of EFX as a kind of file (EfxTokenKinds.ts). */
  semanticTokens({ text, reading }: { text: string; reading: EfxReading }): Uint32Array {
    const highlights = reading.version === 2 ? efxHighlights(text, reading.kind) : efxHighlights(text, reading.kind, { version: 1 });
    return encodedTokens(text, highlights);
  },

  /**
   * The completions at a position of an EFX-2 text, an offset in it, read as a kind of file
   * (efxCompletions), for a request that VS Code made at an offset of the text (asked): the position,
   * or before it on its line, where the word there has been typed on meanwhile. VS Code calls the same
   * for Ctrl+Space and for typing, but while typing it asks only after a character of a word: where no
   * word ends where it asked, the completions are asked for; where one does, they are offered as while
   * typing, which gives what asking gives but in template text, where typing offers nothing. So
   * Ctrl+Space inside a word of template text offers nothing, where the highlighter's editor would
   * offer OTHERWISE, WHEN or INVOKE.
   */
  completions({ text, position, asked, kind }: { text: string; position: number; asked: number; kind: 'template' | 'rules' }):
    EfxCompletionList | null {
    return efxCompletions(text, position, kind, { explicit: !wordEndsAt(text, asked) });
  },
};

export type EfxMethod = keyof typeof METHODS;

/** A request to the worker: its number, the method, and the method's parameters. */
export interface EfxRequest<M extends EfxMethod = EfxMethod> {
  readonly id: number;
  readonly method: M;
  readonly params: Parameters<(typeof METHODS)[M]>[0];
}

/** The answer to a request, by its number: the method's answer, or the message of its error. */
export type EfxAnswer<M extends EfxMethod = EfxMethod> =
  | { readonly id: number; readonly result: ReturnType<(typeof METHODS)[M]> }
  | { readonly id: number; readonly error: string };

parentPort?.on('message', ({ id, method, params }: EfxRequest) => {
  try {
    const result = (METHODS[method] as (parameters: unknown) => unknown)(params);
    // An answer of numbers, as the semantic tokens are, is handed over, not copied.
    parentPort?.postMessage({ id, result } as EfxAnswer, ArrayBuffer.isView(result) ? [result.buffer as ArrayBuffer] : []);
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies EfxAnswer);
  }
});
