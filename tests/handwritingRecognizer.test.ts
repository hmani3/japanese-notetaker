import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recognizeKanjiDrawing } from '../src/services/handwritingRecognizer';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('recognizeKanjiDrawing', () => {
  it('returns empty array immediately when strokes array is empty', async () => {
    const res = await recognizeKanjiDrawing([], 260);
    assert.deepEqual(res, []);
  });

  it('scales coordinates to 300x300 and returns deduplicated kanji-only candidates', async () => {
    let capturedBody: any = null;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify(['SUCCESS', [['ink', ['本', '木', 'ほん', '休木', '体']]]]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;

    const res = await recognizeKanjiDrawing(
      [[{ x: 0, y: 130 }, { x: 260, y: 130 }]],
      260
    );

    assert.deepEqual(capturedBody.requests[0].ink[0], [[0, 300], [150, 150], [0, 20]]);
    assert.deepEqual(res, ['本', '木', '休', '体']);
  });

  it('returns empty array on network error or non-ok status', async () => {
    globalThis.fetch = (async () => {
      throw new Error('network error');
    }) as any;
    assert.deepEqual(await recognizeKanjiDrawing([[{ x: 10, y: 10 }]], 260), []);
  });
});
