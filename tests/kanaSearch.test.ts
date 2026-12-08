import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { katakanaToHiragana, normalizeJapaneseSearch } from '../src/utils/kanaSearch';

describe('kanaSearch', () => {
  it('converts katakana characters to hiragana while leaving kanji and ascii intact', () => {
    assert.equal(katakanaToHiragana('ショ カク'), 'しょ かく');
    assert.equal(katakanaToHiragana('図書館トショカン'), '図書館としょかん');
    assert.equal(katakanaToHiragana('abc123'), 'abc123');
  });

  it('normalizes onyomi katakana and kunyomi okurigana markers for search', () => {
    assert.equal(normalizeJapaneseSearch('ショ'), 'しょ');
    assert.equal(normalizeJapaneseSearch('  ショ  '), 'しょ');
    assert.equal(normalizeJapaneseSearch('か.く'), 'かく');
    assert.equal(normalizeJapaneseSearch('お-ぼ.える・サ'), 'おぼえるさ');
    assert.equal(normalizeJapaneseSearch('Drop Of Water'), 'drop of water');
  });
});
