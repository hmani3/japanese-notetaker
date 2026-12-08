import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignFurigana,
  buildRubySegments,
  parseRubyNotation,
  rubySegmentsToPlainReading,
  trimSharedKanaAffixes,
} from '../src/utils/furigana';

describe('furigana parser & DP aligner', () => {
  it('parses inline bracket notation cleanly across words and punctuation', () => {
    const notation = '貴様[きさま]、禁忌[きんき]の書[しょ]を開[ひら]いたな！';
    const expected = '貴様、禁忌の書を開いたな！';
    const res = parseRubyNotation(notation, expected);

    assert.ok(res);
    assert.deepEqual(res, [
      { text: '貴様', reading: 'きさま' },
      { text: '、' },
      { text: '禁忌', reading: 'きんき' },
      { text: 'の' },
      { text: '書', reading: 'しょ' },
      { text: 'を' },
      { text: '開', reading: 'ひら' },
      { text: 'いたな！' },
    ]);
    assert.equal(res.map((s) => s.text).join(''), expected);
  });

  it('supports fullwidth brackets and trims shared prefix/suffix kana affixes', () => {
    assert.deepEqual(trimSharedKanaAffixes('開いた', 'ひらいた'), [
      { text: '開', reading: 'ひら' },
      { text: 'いた' },
    ]);
    assert.deepEqual(trimSharedKanaAffixes('お名前', 'おなまえ'), [
      { text: 'お' },
      { text: '名前', reading: 'なまえ' },
    ]);

    const res = parseRubyNotation('お名前［おなまえ］を図書館［としょかん］で書[か]く', 'お名前を図書館で書く');
    assert.deepEqual(res, [
      { text: 'お' },
      { text: '名前', reading: 'なまえ' },
      { text: 'を' },
      { text: '図書館', reading: 'としょかん' },
      { text: 'で' },
      { text: '書', reading: 'か' },
      { text: 'く' },
    ]);
  });

  it('keeps kanji iteration mark 々 together and rejects invalid/mismatched notations', () => {
    const rep = parseRubyNotation('人々[ひとびと]は時々[ときどき]笑[わら]う', '人々は時々笑う');
    assert.deepEqual(rep, [
      { text: '人々', reading: 'ひとびと' },
      { text: 'は' },
      { text: '時々', reading: 'ときどき' },
      { text: '笑', reading: 'わら' },
      { text: 'う' },
    ]);

    // Mismatched base text -> null
    assert.equal(parseRubyNotation('貴様[きさま]', '別人'), null);
    // Romaji inside brackets -> null
    assert.equal(parseRubyNotation('貴様[kisama]', '貴様'), null);
    // Kanji inside brackets -> null
    assert.equal(parseRubyNotation('貴様[貴様]', '貴様'), null);
  });

  it('aligns standard dialogue, particle ambiguity, katakana anchors, and punctuation diffs via DP', () => {
    // Ambiguous は particle collision resolved via KANJIDIC readings
    const hana = alignFurigana('花は咲く', 'はなはさく');
    assert.deepEqual(hana, [
      { text: '花', reading: 'はな' },
      { text: 'は' },
      { text: '咲', reading: 'さ' },
      { text: 'く' },
    ]);

    const haha = alignFurigana('母は行く', 'はははいく');
    assert.deepEqual(haha, [
      { text: '母', reading: 'はは' },
      { text: 'は' },
      { text: '行', reading: 'い' },
      { text: 'く' },
    ]);

    // Katakana anchor when reading uses hiragana
    const katakana = alignFurigana('魔法のバリア！', 'まほうのばりあ！');
    assert.deepEqual(katakana, [
      { text: '魔法', reading: 'まほう' },
      { text: 'のバリア！' },
    ]);

    // Punctuation variance (ellipsis vs ASCII dots + spaces + missing final period)
    const punct = alignFurigana('嘘だろ…本当に消えたのか。', 'うそだろ... ほんとうに きえたのか');
    assert.deepEqual(punct, [
      { text: '嘘', reading: 'うそ' },
      { text: 'だろ…' },
      { text: '本当', reading: 'ほんとう' },
      { text: 'に' },
      { text: '消', reading: 'き' },
      { text: 'えたのか。' },
    ]);

    // Pure kanji & pure kana
    assert.deepEqual(alignFurigana('秘密図書館', 'ひみつとしょかん'), [
      { text: '秘密図書館', reading: 'ひみつとしょかん' },
    ]);
    assert.deepEqual(alignFurigana('やめろ！', 'やめろ！'), [{ text: 'やめろ！' }]);
  });

  it('builds ruby segments from explicit segments or legacy reading fallback and reconstructs plain reading', () => {
    const explicit = [{ text: '秘密', reading: 'ひみつ' }, { text: 'だ' }];
    assert.deepEqual(buildRubySegments('秘密だ', 'ひみつだ', explicit), explicit);

    const legacy = buildRubySegments('俺には覚悟があるぞ。', 'おれには かくごが あるぞ。');
    assert.ok(legacy);
    assert.equal(legacy[0].text, '俺');
    assert.equal(legacy[0].reading, 'おれ');
    assert.equal(rubySegmentsToPlainReading(legacy), 'おれには覚悟があるぞ。'.replace('覚悟', 'かくご'));
  });
});
