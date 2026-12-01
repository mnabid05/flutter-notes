import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';
import { beginThoughtTransaction } from '../src/lib/thought';
import { readAgentStream } from '../src/lib/agent-client';
import { streamAnswer } from '../server/companion';
import type { AgentRequest } from '../src/lib/schema';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      content: 'inline*',
      group: 'block',
      attrs: { companionSelection: { default: '' } },
    },
    blockquote: { content: 'block+', group: 'block' },
    text: { group: 'inline' },
  },
});
const paragraph = (text: string) =>
  schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined);

test('a selected passage is preserved and its question stays adjacent inside a long note', () => {
  const doc = schema.nodes.doc.create(null, [
    paragraph('Left never moves backwards.'),
    paragraph('Later thoughts.'),
  ]);
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 1, doc.child(0).nodeSize - 1),
  });
  const tr = beginThoughtTransaction(state);
  assert.equal(tr.doc.childCount, 3);
  assert.equal(tr.doc.child(0).textContent, 'Left never moves backwards.');
  assert.equal(tr.doc.child(1).textContent, '/ ');
  assert.equal(tr.doc.child(1).attrs.companionSelection, 'Left never moves backwards.');
  assert.equal(tr.doc.child(2).textContent, 'Later thoughts.');
  assert.equal(tr.selection.$from.parent, tr.doc.child(1));
  assert.equal(tr.selection.$from.parentOffset, 2);
});

test('nested selections stay intact and invoking the shortcut twice reuses the same question', () => {
  const quote = schema.nodes.blockquote.create(null, paragraph('A quoted thought.'));
  const doc = schema.nodes.doc.create(null, [quote, paragraph('Continue here.')]);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 2, 18) });
  const next = state.apply(beginThoughtTransaction(state));
  assert.ok(next.doc.child(0).eq(quote));
  assert.equal(next.doc.child(1).attrs.companionSelection, 'A quoted thought');
  const twice = beginThoughtTransaction(next);
  assert.ok(twice.doc.eq(next.doc));
  assert.equal(twice.selection.from, next.selection.from);
});

function wire(text: string, byteSize = 7) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, (offset += byteSize)));
    },
  });
}
const finalEvent = {
  type: 'result',
  revision: 'r1',
  answer: { message: 'A small 🦋 idea', blocks: [], mode: 'live' },
};
test('stream parser handles split Unicode and a terminal event without a newline', async () => {
  const messages: string[] = [],
    stages: string[] = [];
  const body = wire(
    [
      JSON.stringify({ type: 'stage', stage: 'Thinking…' }),
      JSON.stringify({ type: 'preview', message: 'A small 🦋' }),
      JSON.stringify(finalEvent),
    ].join('\n'),
    1,
  );
  const result = await readAgentStream(body, 'r1', {
    onStage: (s) => stages.push(s),
    onPreview: (m) => messages.push(m),
  });
  assert.deepEqual(stages, ['Thinking…']);
  assert.deepEqual(messages, ['A small 🦋']);
  assert.deepEqual(result, finalEvent.answer);
});

test('truncated, stale and malformed streams cannot masquerade as completed answers', async () => {
  const callbacks = { onStage: () => {} };
  await assert.rejects(
    readAgentStream(wire('{"type":"preview","message":"unfinished"}\n'), 'r1', callbacks),
    /before.*finished/,
  );
  await assert.rejects(
    readAgentStream(wire(JSON.stringify(finalEvent)), 'r2', callbacks),
    /older request/,
  );
  await assert.rejects(
    readAgentStream(
      wire(
        JSON.stringify({
          ...finalEvent,
          answer: { ...finalEvent.answer, blocks: [{ type: 'html', content: '<script>' }] },
        }),
      ),
      'r1',
      callbacks,
    ),
    /invalid response/,
  );
  await assert.rejects(
    readAgentStream(wire('{"type":"error","message":"Lost connection"}\n'), 'r1', callbacks),
    /Lost connection/,
  );
});

const request: AgentRequest = {
  noteId: 'stream-test',
  prompt: 'Explain this',
  selection: 'Left never moves backwards.',
  context: 'A window of unique characters.',
  revision: 'r1',
  intent: 'ask',
  intervention: 'medium',
  history: [],
};
function modelFor(parts: string[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        initialDelayInMs: 0,
        chunkDelayInMs: 90,
        chunks: [
          { type: 'text-start' as const, id: 'text-1' },
          ...parts.map((delta) => ({ type: 'text-delta' as const, id: 'text-1', delta })),
          { type: 'text-end' as const, id: 'text-1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: undefined },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 20, text: 20, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  });
}
test('the real SDK pipeline streams text early, includes the selection, and validates final blocks', async () => {
  const model = modelFor([
    '{"message":"A small',
    ' example helps',
    '","blocks":[{"type":"math","content":"L \\geq 0"}]}'.replace('\\geq', '\\\\geq'),
  ]);
  const previews: string[] = [];
  const result = await streamAnswer(
    request,
    new AbortController().signal,
    (m) => previews.push(m),
    model,
  );
  assert.ok(previews.includes('A small'));
  assert.equal(result.message, 'A small example helps');
  assert.deepEqual(result.blocks, [{ type: 'math', content: 'L \\geq 0' }]);
  assert.ok(JSON.stringify(model.doStreamCalls[0].prompt).includes(request.selection));
});

test('invalid generated blocks fail the request and ambient messages do not emit previews', async () => {
  await assert.rejects(
    streamAnswer(
      request,
      new AbortController().signal,
      () => {},
      modelFor(['{"message":"hello","blocks":[{"type":"html","content":"bad"}]}']),
    ),
  );
  const previews: string[] = [];
  await streamAnswer(
    { ...request, intent: 'ambient' },
    new AbortController().signal,
    (m) => previews.push(m),
    modelFor(['{"message":"hello","blocks":[]}']),
  );
  assert.deepEqual(previews, []);
});

test('canceling during a streamed reply prevents completion', async () => {
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(
    streamAnswer(
      request,
      controller.signal,
      () => {
        count++;
        controller.abort();
      },
      modelFor(['{"message":"An unfinished', ' reply', '","blocks":[]}']),
    ),
    /abort/i,
  );
  assert.equal(count, 1);
});
