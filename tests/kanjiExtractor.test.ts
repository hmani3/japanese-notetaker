import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractKanji } from '../src/services/kanjiExtractor';

describe('extractKanji', () => {
  it('returns empty results for empty input and non-kanji text', () => {
    assert.deepEqual(extractKanji(''), { all: [], unique: [], counts: {} });
    assert.deepEqual(extractKanji('ひらがな・カタカナ！abc 123'), {
      all: [],
      unique: [],
      counts: {},
    });
  });

  it('extracts CJK unified, Extension A, and compatibility ideographs in order with counts', () => {
    // 﨑 = CJK compatibility (\uFA11), 㐀 = Extension A (\u3400)
    const sample = '図書館で秘書の約束をした！図書館でまた書こう。﨑㐀';
    const res = extractKanji(sample);

    assert.deepEqual(res.all, [
      '図',
      '書',
      '館',
      '秘',
      '書',
      '約',
      '束',
      '図',
      '書',
      '館',
      '書',
      '﨑',
      '㐀',
    ]);
    assert.deepEqual(res.unique, ['図', '書', '館', '秘', '約', '束', '﨑', '㐀']);
    assert.deepEqual(res.counts, {
      図: 2,
      書: 4,
      館: 2,
      秘: 1,
      約: 1,
      束: 1,
      﨑: 1,
      㐀: 1,
    });
  });
});
