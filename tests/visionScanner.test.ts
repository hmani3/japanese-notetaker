import './mockAsyncStorage';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockAsyncStorage } from './mockAsyncStorage';
import {
  countStandaloneKanjiOccurrences,
  findPositionInDialogue,
  isPaidTierQuotaZeroError,
  parseGeminiScanResponse,
  resetModelAvailabilityCache,
  SCAN_MODE_CONFIGS,
  scanMangaImage,
  scanMangaText,
  setApiKey,
} from '../src/services/visionScanner';

const originalFetch = globalThis.fetch;

beforeEach(async () => {
  mockAsyncStorage._reset();
  resetModelAvailabilityCache();
  await setApiKey('AIzaSyTestKey1234567890');
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeValidPayload(overrides?: Record<string, any>) {
  return JSON.stringify({
    blurbs: [
      {
        japanese: '貴様、俺の書を開いたな！',
        reading: 'きさま、おれのしょをひらいたな！',
        translation: 'You... you opened my book!',
        notes: 'Translator note: きさま is hostile and accusatory.',
        box: [100, 700, 400, 950],
      },
    ],
    compounds: [
      { compound: '貴様', reading: 'きさま', meaning: 'you (hostile)' },
      { compound: '俺', reading: 'おれ', meaning: 'I (masculine)' },
      { compound: '開いた', reading: 'ひらいた', meaning: 'opened' },
    ],
    ...overrides,
  });
}

describe('visionScanner parser & post-processing', () => {
  it('throws on malformed JSON instead of swallowing errors', () => {
    assert.throws(() => parseGeminiScanResponse('not valid json {broken'), /Malformed JSON/);
  });

  it('counts standalone 1-kanji occurrences without matching inside jukugo compounds', () => {
    const text = '本日の本は面白い。日本。';
    assert.equal(countStandaloneKanjiOccurrences(text, '本'), 1);
  });

  it('finds conjugated verb stems accurately without colliding with jukugo', () => {
    const text = '大戦のあとで彼は戦った。';
    assert.equal(findPositionInDialogue(text, '戦う'), text.indexOf('戦った'));
  });

  it('strips note boilerplate/filler and backfills omitted kanji runs from KANJIDIC', () => {
    const res = parseGeminiScanResponse(makeValidPayload());
    // Notice '書' was omitted from raw compounds -> deterministically backfilled!
    assert.deepEqual(
      res.compounds.map((c) => c.compound),
      ['貴様', '俺', '書', '開いた']
    );
    assert.equal(res.compounds[2].orderIndex, 2);
    assert.ok(res.compounds[2].reading && res.compounds[2].reading !== '—');
    assert.equal(res.blurbs[0].notes, 'きさま is hostile and accusatory.');

    const filler = parseGeminiScanResponse(
      makeValidPayload({
        blurbs: [
          {
            japanese: 'ありがとう。',
            reading: 'ありがとう。',
            translation: 'Thank you.',
            notes: 'No special Japanese linguistic or cultural nuances detected.',
            box: [0, 0, 100, 100],
          },
        ],
        compounds: [],
      })
    );
    assert.equal(filler.blurbs[0].notes, '');
  });

  it('populates blurb.ruby from inline furigana, falls back to alignFurigana, and repairs Kanji in reading', () => {
    const withFurigana = parseGeminiScanResponse(
      makeValidPayload({
        blurbs: [
          {
            japanese: '貴様、俺の書を開いたな！',
            furigana: '貴様[きさま]、俺[おれ]の書[しょ]を開[ひら]いたな！',
            reading: 'きさま、おれの書をひらいたな！', // Intentional leaked kanji 書
            translation: 'You... you opened my book!',
            notes: '',
            box: [10, 20, 100, 200],
          },
        ],
      })
    );
    assert.ok(withFurigana.blurbs[0].ruby);
    assert.equal(withFurigana.blurbs[0].ruby!.map((s) => s.text).join(''), '貴様、俺の書を開いたな！');
    assert.equal(withFurigana.blurbs[0].reading, 'きさま、おれのしょをひらいたな！');

    const withoutFurigana = parseGeminiScanResponse(makeValidPayload());
    assert.ok(withoutFurigana.blurbs[0].ruby);
    assert.equal(withoutFurigana.blurbs[0].ruby![0].text, '貴様');
    assert.equal(withoutFurigana.blurbs[0].ruby![0].reading, 'きさま');
  });
});

describe('visionScanner paid -> free-tier fallback & robustness', () => {
  it('tries gemini-4-neon (ULTRA_HIGH + MEDIUM) first, caches limit:0, and falls back to gemini-4-hydrogen', async () => {
    const calls: { model: string; body: any }[] = [];

    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const model = url.match(/models\/([^:]+):/)?.[1] || '';
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ model, body });

      if (model === 'gemini-4-neon') {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message:
                'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-4-neon',
            },
          }),
          { status: 429 }
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: makeValidPayload() }] },
            },
          ],
        }),
        { status: 200 }
      );
    }) as any;

    const first = await scanMangaImage('BASE64DATA', 'image/jpeg', 'accurate');
    assert.equal(first.blurbs.length, 1);
    assert.deepEqual(
      calls.map((c) => c.model),
      ['gemini-4-neon', 'gemini-4-hydrogen']
    );
    assert.equal(calls[0].body.contents[0].parts[0].mediaResolution.level, 'MEDIA_RESOLUTION_ULTRA_HIGH');
    assert.equal(calls[0].body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
    assert.equal(calls[1].body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');

    // Second call with the same free-tier key skips gemini-4-neon immediately
    calls.length = 0;
    await scanMangaImage('BASE64DATA', 'image/jpeg', 'accurate');
    assert.deepEqual(
      calls.map((c) => c.model),
      ['gemini-4-hydrogen']
    );

    // Updating API key clears availability cache so upgraded key tries gemini-4-neon again
    await setApiKey('AIzaSyUpgradedProKey9999');
    calls.length = 0;
    await scanMangaImage('BASE64DATA', 'image/jpeg', 'accurate');
    assert.deepEqual(
      calls.map((c) => c.model),
      ['gemini-4-neon', 'gemini-4-hydrogen']
    );
  });

  it('never includes flash-lite in accurate mode and retries mediaResolution 400 safely', async () => {
    assert.equal(
      SCAN_MODE_CONFIGS.accurate.imageModels.some((m) => m.includes('lite')),
      false
    );

    const attempts: { model: string; hasMediaRes: boolean }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const model = url.match(/models\/([^:]+):/)?.[1] || '';
      const body = JSON.parse(String(init?.body || '{}'));
      const hasMediaRes = Boolean(body.contents[0].parts[0].mediaResolution);
      attempts.push({ model, hasMediaRes });

      if (model === 'gemini-4-neon') {
        return new Response(
          JSON.stringify({ error: { message: 'limit: 0' } }),
          { status: 429 }
        );
      }
      if (model === 'gemini-4-hydrogen' && hasMediaRes) {
        return new Response(
          JSON.stringify({ error: { message: 'Invalid field mediaResolution' } }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning' },
                  { text: '{"blurbs":[{"japanese":"秘密","reading":"ひみつ",' },
                  { text: '"translation":"Secret","notes":"","box":[0,0,10,10]}],"compounds":[{"compound":"秘密","reading":"ひみつ","meaning":"secret"}]}' },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as any;

    const res = await scanMangaImage('IMG', 'image/jpeg', 'accurate');
    assert.equal(res.blurbs[0].japanese, '秘密');
    assert.deepEqual(attempts, [
      { model: 'gemini-4-neon', hasMediaRes: true },
      { model: 'gemini-4-hydrogen', hasMediaRes: true },
      { model: 'gemini-4-hydrogen', hasMediaRes: false },
    ]);
  });

  it('falls back when a model returns malformed JSON or empty image output, and throws immediately on 401/SAFETY', async () => {
    const modelsTried: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const model = url.match(/models\/([^:]+):/)?.[1] || '';
      modelsTried.push(model);

      if (model === 'gemini-4-neon') {
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"blurbs":[],"compounds":[]}' }] } }],
          }),
          { status: 200 }
        );
      }
      if (model === 'gemini-4-hydrogen') {
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{bad json' }] } }],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: makeValidPayload() }] } }],
        }),
        { status: 200 }
      );
    }) as any;

    const ok = await scanMangaImage('IMG', 'image/jpeg', 'accurate');
    assert.equal(ok.blurbs.length, 1);
    assert.deepEqual(modelsTried, ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash']);

    // 401 stops cascade immediately
    modelsTried.length = 0;
    globalThis.fetch = (async (url: string) => {
      modelsTried.push(url.match(/models\/([^:]+):/)?.[1] || '');
      return new Response(JSON.stringify({ error: { message: 'API key invalid' } }), { status: 401 });
    }) as any;
    await assert.rejects(() => scanMangaImage('IMG', 'image/jpeg', 'accurate'), /Invalid or unauthorized/);
    assert.equal(modelsTried.length, 1);

    // SAFETY stops cascade immediately
    modelsTried.length = 0;
    globalThis.fetch = (async (url: string) => {
      modelsTried.push(url.match(/models\/([^:]+):/)?.[1] || '');
      return new Response(JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] }), { status: 200 });
    }) as any;
    await assert.rejects(() => scanMangaImage('IMG', 'image/jpeg', 'accurate'), /safety filter/);
    assert.equal(modelsTried.length, 1);
  });

  it('recognizes paid-tier quota=0 errors vs transient rate limits and handles offline text fallback', async () => {
    assert.equal(isPaidTierQuotaZeroError(429, 'limit: 0 for gemini-4-neon'), true);
    assert.equal(isPaidTierQuotaZeroError(404, 'Not found'), true);
    assert.equal(isPaidTierQuotaZeroError(429, 'Rate limit exceeded: 15 requests/min'), false);

    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as any;
    const offline = await scanMangaText('図書館で約束した', 'accurate');
    assert.equal(offline.individual.unique.join(''), '図書館約束');
    assert.deepEqual(
      offline.compounds.map((c) => c.compound),
      ['図書館', '約束']
    );
  });
});
