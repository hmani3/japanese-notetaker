import { RubySegment } from '../types';
import { lookupKanji } from '../services/dictionary';
import { katakanaToHiragana } from './kanaSearch';

const RUBY_KANJI_CHAR = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF\u3005\u3006\u30F6]/;
const STRICT_KANJI_CHAR = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/;
const LATIN_CHAR = /[A-Za-z]/;
const NORM_PUNCT_CHAR = /^[、。！？…・,.!?「」『』（）()\-—―~～:：;；]$/;

export interface CompoundReadingHint {
  compound: string;
  reading: string;
}

function normalizeAnchorString(text: string): string {
  return katakanaToHiragana(text)
    .replace(/\.\.\./g, '…')
    .replace(/！/g, '!')
    .replace(/？/g, '?')
    .replace(/、/g, ',')
    .replace(/。/g, '.')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function isPureReadingSliceValid(reading: string): boolean {
  if (!reading) return false;
  if (STRICT_KANJI_CHAR.test(reading) || LATIN_CHAR.test(reading)) return false;
  // Disallow sentence-ending punctuation inside a kanji reading slice
  for (let i = 0; i < reading.length; i++) {
    if (NORM_PUNCT_CHAR.test(reading[i])) return false;
  }
  return true;
}

function mergePlainSegments(segments: RubySegment[]): RubySegment[] {
  const merged: RubySegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && !prev.reading && !seg.reading) {
      prev.text += seg.text;
    } else {
      merged.push(seg.reading ? { text: seg.text, reading: seg.reading } : { text: seg.text });
    }
  }
  return merged;
}

/**
 * Strips shared leading/trailing kana from a bracketed token such as 開いた[ひらいた]
 * into [{ text: '開', reading: 'ひら' }, { text: 'いた' }].
 */
export function trimSharedKanaAffixes(base: string, rawReading: string): RubySegment[] {
  const reading = katakanaToHiragana(rawReading).replace(/\s+/g, '');
  if (!base) return [];

  let leftIdx = 0;
  let rStart = 0;
  while (
    leftIdx < base.length &&
    rStart < reading.length &&
    !RUBY_KANJI_CHAR.test(base[leftIdx]) &&
    katakanaToHiragana(base[leftIdx]) === reading[rStart]
  ) {
    leftIdx += 1;
    rStart += 1;
  }

  let rightIdx = base.length;
  let rEnd = reading.length;
  while (
    rightIdx > leftIdx &&
    rEnd > rStart &&
    !RUBY_KANJI_CHAR.test(base[rightIdx - 1]) &&
    katakanaToHiragana(base[rightIdx - 1]) === reading[rEnd - 1]
  ) {
    rightIdx -= 1;
    rEnd -= 1;
  }

  const out: RubySegment[] = [];
  const prefix = base.slice(0, leftIdx);
  const coreBase = base.slice(leftIdx, rightIdx);
  const coreReading = reading.slice(rStart, rEnd);
  const suffix = base.slice(rightIdx);

  if (prefix) out.push({ text: prefix });
  if (coreBase) {
    if (STRICT_KANJI_CHAR.test(coreBase) && isPureReadingSliceValid(coreReading)) {
      out.push({ text: coreBase, reading: coreReading });
    } else {
      out.push({ text: coreBase });
    }
  }
  if (suffix) out.push({ text: suffix });
  return out;
}

function validateSegments(segments: RubySegment[], expectedJapanese?: string): RubySegment[] | null {
  if (segments.length === 0) return null;

  let working = mergePlainSegments(segments);

  if (expectedJapanese !== undefined) {
    const joined = working.map((s) => s.text).join('');
    if (joined !== expectedJapanese) {
      if (joined.replace(/\s+/g, '') !== expectedJapanese.replace(/\s+/g, '')) {
        return null;
      }
      // Rebuild segments matching exact whitespace from expectedJapanese
      const rebuilt: RubySegment[] = [];
      let expPos = 0;
      for (const seg of working) {
        if (seg.reading) {
          let consumed = '';
          for (const ch of seg.text) {
            if (/\s/.test(ch)) continue;
            while (expPos < expectedJapanese.length && /\s/.test(expectedJapanese[expPos])) {
              rebuilt.push({ text: expectedJapanese[expPos++] });
            }
            if (expectedJapanese[expPos] !== ch) return null;
            consumed += expectedJapanese[expPos++];
          }
          rebuilt.push({ text: consumed, reading: seg.reading });
        } else {
          let plainOut = '';
          for (const ch of seg.text) {
            if (/\s/.test(ch)) continue;
            while (expPos < expectedJapanese.length && /\s/.test(expectedJapanese[expPos])) {
              plainOut += expectedJapanese[expPos++];
            }
            if (expectedJapanese[expPos] !== ch) return null;
            plainOut += expectedJapanese[expPos++];
          }
          if (plainOut) rebuilt.push({ text: plainOut });
        }
      }
      if (expPos < expectedJapanese.length) {
        rebuilt.push({ text: expectedJapanese.slice(expPos) });
      }
      working = mergePlainSegments(rebuilt);
      if (working.map((s) => s.text).join('') !== expectedJapanese) {
        return null;
      }
    }
  }

  for (const seg of working) {
    if (STRICT_KANJI_CHAR.test(seg.text)) {
      if (!seg.reading || !isPureReadingSliceValid(seg.reading)) {
        return null;
      }
    } else if (seg.reading !== undefined) {
      return null;
    }
  }

  return working;
}

/**
 * Parses inline bracket notation such as `貴様[きさま]、禁忌[きんき]の書[しょ]を開[ひら]いたな！`
 * into validated RubySegments whose concatenated `.text` matches `expectedJapanese`.
 */
export function parseRubyNotation(
  notation: string,
  expectedJapanese?: string
): RubySegment[] | null {
  if (!notation || !notation.trim()) return null;

  const segments: RubySegment[] = [];
  const tokenRegex = /([^\[\]\uFF3B\uFF3D]+)[\[\uFF3B]([^\[\]\uFF3B\uFF3D]*)[\]\uFF3D]/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(notation)) !== null) {
    if (match.index > cursor) {
      segments.push({ text: notation.slice(cursor, match.index) });
    }

    const chunk = match[1];
    const bracketReading = match[2];

    let firstKanji = -1;
    for (let i = 0; i < chunk.length; i++) {
      if (RUBY_KANJI_CHAR.test(chunk[i])) {
        firstKanji = i;
        break;
      }
    }

    if (firstKanji === -1) {
      segments.push({ text: chunk });
    } else {
      // Split prefix kana before first Kanji, keep trailing okurigana inside trimSharedKanaAffixes
      let targetStart = firstKanji;
      // Check if chunk contains non-kanji words separated before the final kanji block (e.g. "のです車[くるま]")
      for (let i = chunk.length - 1; i >= firstKanji; i--) {
        if (RUBY_KANJI_CHAR.test(chunk[i])) {
          // Walk backwards over contiguous kanji/ruby-kanji characters, or split if preceding kana isn't an affix
          let j = i;
          while (j > firstKanji && RUBY_KANJI_CHAR.test(chunk[j - 1])) {
            j -= 1;
          }
          // Check if all earlier chars from firstKanji..j have no kanji (already handled) or are separated by kana/punct
          if (j > firstKanji) {
            targetStart = j;
          }
          break;
        }
      }

      const normBracketRead = katakanaToHiragana(bracketReading).replace(/\s+/g, '');
      let pullLen = 0;
      const maxPull = Math.min(targetStart, normBracketRead.length);
      for (let len = maxPull; len >= 1; len--) {
        const candidateSuffix = chunk.slice(targetStart - len, targetStart);
        let hasNonKanaOnly = true;
        for (const ch of candidateSuffix) {
          if (RUBY_KANJI_CHAR.test(ch) || NORM_PUNCT_CHAR.test(ch) || /\s/.test(ch)) {
            hasNonKanaOnly = false;
            break;
          }
        }
        if (
          hasNonKanaOnly &&
          katakanaToHiragana(candidateSuffix) === normBracketRead.slice(0, len)
        ) {
          pullLen = len;
          break;
        }
      }
      targetStart -= pullLen;

      const before = chunk.slice(0, targetStart);
      if (before) {
        segments.push({ text: before });
      }
      const targetSpan = chunk.slice(targetStart);
      const trimmed = trimSharedKanaAffixes(targetSpan, bracketReading);
      segments.push(...trimmed);
    }

    cursor = match.index + match[0].length;
  }

  if (cursor < notation.length) {
    segments.push({ text: notation.slice(cursor) });
  }

  return validateSegments(segments, expectedJapanese);
}

interface TextChunk {
  isKanji: boolean;
  text: string;
}

function splitIntoRubyChunks(japanese: string): TextChunk[] {
  const chunks: TextChunk[] = [];
  for (const ch of japanese) {
    const isKanji = RUBY_KANJI_CHAR.test(ch);
    const prev = chunks[chunks.length - 1];
    if (prev && prev.isKanji === isKanji) {
      prev.text += ch;
    } else {
      chunks.push({ isKanji, text: ch });
    }
  }
  return chunks;
}

function getKanjiReadingsSet(kanji: string): { exact: Set<string>; stems: Set<string> } {
  const details = lookupKanji(kanji);
  const exact = new Set<string>();
  const stems = new Set<string>();

  for (const r of details.kunyomi) {
    const clean = katakanaToHiragana(r.replace(/[.\-]/g, '').trim());
    if (clean) exact.add(clean);
    const dotIdx = r.indexOf('.');
    if (dotIdx > 0) {
      const stem = katakanaToHiragana(r.slice(0, dotIdx).replace(/\-/g, '').trim());
      if (stem) stems.add(stem);
    }
  }
  for (const r of details.onyomi) {
    const clean = katakanaToHiragana(r.replace(/[.\-]/g, '').trim());
    if (clean) exact.add(clean);
  }
  return { exact, stems };
}

function scoreKanjiCandidate(
  kanjiChunk: string,
  candNorm: string,
  nextAnchorNorm: string,
  compounds: CompoundReadingHint[]
): number {
  let score = 0;
  const kLen = kanjiChunk.length;

  // Compound hint boost (exact match or verb/adjective stem match against compounds list)
  for (const hint of compounds) {
    if (!hint.compound || !hint.reading) continue;
    const hRead = katakanaToHiragana(hint.reading).replace(/\s+/g, '');
    if (hint.compound === kanjiChunk && hRead === candNorm) {
      score += 100;
      break;
    }
    if (hint.compound.startsWith(kanjiChunk) && nextAnchorNorm) {
      const rest = hint.compound.slice(kanjiChunk.length);
      const normRest = normalizeAnchorString(rest);
      if (normRest && nextAnchorNorm.startsWith(normRest) && hRead === candNorm + normRest) {
        score += 100;
        break;
      }
    }
  }

  if (kLen === 1 && !/[\u3005\u3006\u30F6]/.test(kanjiChunk)) {
    const { exact, stems } = getKanjiReadingsSet(kanjiChunk);
    if (exact.has(candNorm)) {
      score += 45;
    } else if (stems.has(candNorm)) {
      score += 30;
    }
  } else if (kLen >= 2) {
    const first = kanjiChunk[0];
    const last = kanjiChunk[kLen - 1];
    if (STRICT_KANJI_CHAR.test(first)) {
      const { exact, stems } = getKanjiReadingsSet(first);
      let firstMatched = false;
      for (const r of [...exact, ...stems]) {
        if (candNorm.startsWith(r) || (r.length >= 2 && candNorm.startsWith(r.slice(0, r.length - 1) + 'っ'))) {
          firstMatched = true;
          break;
        }
      }
      if (firstMatched) score += 14;
    }
    if (STRICT_KANJI_CHAR.test(last)) {
      const { exact, stems } = getKanjiReadingsSet(last);
      let lastMatched = false;
      for (const r of [...exact, ...stems]) {
        if (candNorm.endsWith(r)) {
          lastMatched = true;
          break;
        }
      }
      if (lastMatched) score += 10;
    }
  }

  const len = candNorm.length;
  if (len >= kLen) score += 5;
  score -= Math.abs(len - kLen * 2) * 2;
  return score;
}

function matchAnchorPositions(
  normAnchor: string,
  normRead: string,
  startPos: number
): { endPos: number; score: number }[] {
  const bestByState = new Map<string, number>();
  const results = new Map<number, number>();
  const queue: { aIdx: number; rPos: number; score: number }[] = [
    { aIdx: 0, rPos: startPos, score: 0 },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.aIdx === normAnchor.length) {
      const existing = results.get(cur.rPos);
      if (existing === undefined || cur.score > existing) {
        results.set(cur.rPos, cur.score);
      }
      // Also allow skipping trailing punctuation in normRead
      if (cur.rPos < normRead.length && NORM_PUNCT_CHAR.test(normRead[cur.rPos])) {
        const key = `${cur.aIdx}:${cur.rPos + 1}`;
        const nextScore = cur.score - 4;
        if ((bestByState.get(key) ?? -Infinity) < nextScore) {
          bestByState.set(key, nextScore);
          queue.push({ aIdx: cur.aIdx, rPos: cur.rPos + 1, score: nextScore });
        }
      }
      continue;
    }

    const aChar = normAnchor[cur.aIdx];
    const rChar = cur.rPos < normRead.length ? normRead[cur.rPos] : '';

    if (rChar && aChar === rChar) {
      const key = `${cur.aIdx + 1}:${cur.rPos + 1}`;
      const nextScore = cur.score + 20;
      if ((bestByState.get(key) ?? -Infinity) < nextScore) {
        bestByState.set(key, nextScore);
        queue.push({ aIdx: cur.aIdx + 1, rPos: cur.rPos + 1, score: nextScore });
      }
    }

    if (NORM_PUNCT_CHAR.test(aChar)) {
      const key = `${cur.aIdx + 1}:${cur.rPos}`;
      const nextScore = cur.score - 4;
      if ((bestByState.get(key) ?? -Infinity) < nextScore) {
        bestByState.set(key, nextScore);
        queue.push({ aIdx: cur.aIdx + 1, rPos: cur.rPos, score: nextScore });
      }
    }

    if (rChar && NORM_PUNCT_CHAR.test(rChar)) {
      const key = `${cur.aIdx}:${cur.rPos + 1}`;
      const nextScore = cur.score - 4;
      if ((bestByState.get(key) ?? -Infinity) < nextScore) {
        bestByState.set(key, nextScore);
        queue.push({ aIdx: cur.aIdx, rPos: cur.rPos + 1, score: nextScore });
      }
    }
  }

  return Array.from(results.entries())
    .map(([endPos, score]) => ({ endPos, score }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Aligns a full-sentence hiragana `reading` against the original `japanese` string
 * using memoized dynamic programming + KANJIDIC/compound reading priors.
 */
export function alignFurigana(
  japanese: string,
  reading: string,
  compounds: CompoundReadingHint[] = []
): RubySegment[] | null {
  if (!japanese) return null;

  const chunks = splitIntoRubyChunks(japanese);
  if (!chunks.some((c) => c.isKanji)) {
    return [{ text: japanese }];
  }

  const normRead = normalizeAnchorString(reading || '');
  if (!normRead) return null;

  type DpEntry = { score: number; slices: (string | undefined)[] } | null;
  const memo = new Map<string, DpEntry>();

  function solve(chunkIdx: number, readPos: number): DpEntry {
    if (chunkIdx === chunks.length) {
      // Allow trailing punctuation differences at the very end of reading
      for (let i = readPos; i < normRead.length; i++) {
        if (!NORM_PUNCT_CHAR.test(normRead[i])) return null;
      }
      return { score: 0, slices: [] };
    }

    const cacheKey = `${chunkIdx}:${readPos}`;
    if (memo.has(cacheKey)) {
      return memo.get(cacheKey)!;
    }

    const chunk = chunks[chunkIdx];
    let best: DpEntry = null;

    if (!chunk.isKanji) {
      const normAnchor = normalizeAnchorString(chunk.text);
      const matches = matchAnchorPositions(normAnchor, normRead, readPos);
      for (const m of matches) {
        const sub = solve(chunkIdx + 1, m.endPos);
        if (!sub) continue;
        const total = m.score + sub.score;
        if (!best || total > best.score) {
          best = { score: total, slices: [undefined, ...sub.slices] };
        }
      }
    } else {
      const maxLen = Math.min(normRead.length - readPos, chunk.text.length * 5 + 3);
      const nextChunk = chunks[chunkIdx + 1];
      const nextAnchorNorm =
        nextChunk && !nextChunk.isKanji ? normalizeAnchorString(nextChunk.text) : '';

      for (let len = 1; len <= maxLen; len++) {
        const cand = normRead.slice(readPos, readPos + len);
        if (!isPureReadingSliceValid(cand)) {
          break;
        }
        const sub = solve(chunkIdx + 1, readPos + len);
        if (!sub) continue;
        const stepScore = scoreKanjiCandidate(chunk.text, cand, nextAnchorNorm, compounds);
        const total = stepScore + sub.score;
        if (!best || total > best.score) {
          best = { score: total, slices: [cand, ...sub.slices] };
        }
      }
    }

    memo.set(cacheKey, best);
    return best;
  }

  const solution = solve(0, 0);
  if (!solution) return null;

  const segments: RubySegment[] = chunks.map((chunk, idx) =>
    chunk.isKanji
      ? { text: chunk.text, reading: solution.slices[idx] }
      : { text: chunk.text }
  );

  return validateSegments(segments, japanese);
}

/**
 * Resolves displayable inline ruby segments from explicit precomputed segments or falls back
 * to DP alignment using `reading` (preserving backwards compatibility for older History scans).
 */
export function buildRubySegments(
  japanese: string,
  reading?: string,
  explicitRuby?: RubySegment[],
  compounds?: CompoundReadingHint[]
): RubySegment[] | null {
  if (!japanese) return null;

  if (explicitRuby && explicitRuby.length > 0) {
    const valid = validateSegments(explicitRuby, japanese);
    if (valid) return valid;
  }

  if (!STRICT_KANJI_CHAR.test(japanese)) {
    return [{ text: japanese }];
  }

  if (!reading || !reading.trim()) {
    return null;
  }

  return alignFurigana(japanese, reading, compounds);
}

/**
 * Reconstructs a plain hiragana/katakana reading string from ruby segments.
 */
export function rubySegmentsToPlainReading(segments: RubySegment[]): string {
  return segments.map((s) => s.reading || s.text).join('');
}
