import AsyncStorage from '@react-native-async-storage/async-storage';
import { DialogueBlurb, ExtractedScanData, ScanMode, ScannedCompoundItem } from '../types';
import { lookupKanji } from './dictionary';
import { extractKanji } from './kanjiExtractor';
import { katakanaToHiragana } from '../utils/kanaSearch';
import {
  alignFurigana,
  parseRubyNotation,
  rubySegmentsToPlainReading,
} from '../utils/furigana';

const API_KEY_STORAGE = '@manga_kanji_gemini_key';
const DEFAULT_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY || '';
const FAST_TEXT_TIMEOUT_MS = 12000;
const UNAVAILABLE_MODEL_TTL_MS = 10 * 60 * 1000;

type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
type MediaResolutionLevel = 'MEDIA_RESOLUTION_HIGH' | 'MEDIA_RESOLUTION_ULTRA_HIGH';

interface ScanModeConfig {
  imageModels: string[];
  textModels: string[];
  mediaResolution: MediaResolutionLevel;
  systemInstruction: string;
  imagePrompt: string;
  thinkingByPrefix: { prefix: string; level: ThinkingLevel }[];
  timeoutsByPrefix: { prefix: string; timeoutMs: number }[];
  defaultTimeoutMs: number;
}

const unavailableModelsByKey = new Map<string, Map<string, number>>();

function getKeyFingerprint(apiKey: string): string {
  return `${apiKey.slice(0, 8)}:${apiKey.slice(-4)}:${apiKey.length}`;
}

/**
 * Clears cached paid-tier quota availability entries (e.g. after saving a new key).
 */
export function resetModelAvailabilityCache(): void {
  unavailableModelsByKey.clear();
}

/**
 * Returns true when an API response indicates a model is unavailable or has zero free-tier quota
 * (e.g. paid-only models like Gemini 4 Neon when billing/credits are not linked).
 */
export function isPaidTierQuotaZeroError(status: number, message: string): boolean {
  return status === 404 || (status === 429 && /limit:\s*0/i.test(message));
}

function getAvailableModels(apiKey: string, models: string[], now: number = Date.now()): string[] {
  const fp = getKeyFingerprint(apiKey);
  const keyMap = unavailableModelsByKey.get(fp);
  if (!keyMap) return models;

  for (const [model, expiresAt] of Array.from(keyMap.entries())) {
    if (expiresAt <= now) {
      keyMap.delete(model);
    }
  }

  const filtered = models.filter((m) => (keyMap.get(m) ?? 0) <= now);
  if (filtered.length > 0) {
    return filtered;
  }

  keyMap.clear();
  return models;
}

function markModelUnavailable(apiKey: string, model: string, now: number = Date.now()): void {
  const fp = getKeyFingerprint(apiKey);
  let keyMap = unavailableModelsByKey.get(fp);
  if (!keyMap) {
    keyMap = new Map<string, number>();
    unavailableModelsByKey.set(fp, keyMap);
  }
  keyMap.set(model, now + UNAVAILABLE_MODEL_TTL_MS);
}

export async function getApiKey(): Promise<string> {
  const custom = await AsyncStorage.getItem(API_KEY_STORAGE);
  const key = custom || DEFAULT_KEY;
  if (!key) {
    throw new Error('Gemini API key is not configured. Tap "Key" in the top right to add yours.');
  }
  return key;
}

export async function setApiKey(key: string): Promise<void> {
  await AsyncStorage.setItem(API_KEY_STORAGE, key.trim());
  resetModelAvailabilityCache();
}

const SCAN_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    blurbs: {
      type: 'ARRAY',
      description:
        'All speech bubbles, thought bubbles, and narration boxes in exact manga reading order (right-to-left, top-to-bottom).',
      items: {
        type: 'OBJECT',
        properties: {
          japanese: {
            type: 'STRING',
            description: 'Exact Japanese text transcribed from the bubble (omit tiny furigana).',
          },
          furigana: {
            type: 'STRING',
            description:
              'Exact Japanese text with contextual hiragana furigana in square brackets directly after every Kanji or Kanji compound (e.g. 貴様[きさま]、禁忌[きんき]の書[しょ]を開[ひら]いたな！). Put brackets ONLY on Kanji, never on kana/katakana, ZERO kanji or romaji inside brackets.',
          },
          reading: {
            type: 'STRING',
            description:
              'Complete sentence with EVERY Kanji converted to its contextual hiragana reading (preserve katakana words/punctuation, natural spacing, ZERO kanji, ZERO romaji).',
          },
          translation: {
            type: 'STRING',
            description: 'Natural, idiomatic English translation matching character tone.',
          },
          notes: {
            type: 'STRING',
            description:
              'Concise ENGLISH translator footnote ONLY when there is notable Japanese linguistic, literary, or cultural nuance (archaic kanji, classical/literary phrasing, dialect, register shift, idiom, wordplay, cultural context). Write Japanese terms in hiragana/kanji—NEVER romaji. Return "" for plain lines.',
          },
          box: {
            type: 'ARRAY',
            description: 'Bounding box [ymin, xmin, ymax, xmax] on 0-1000 scale.',
            items: { type: 'INTEGER' },
          },
        },
        required: ['japanese', 'furigana', 'reading', 'translation', 'notes', 'box'],
      },
    },
    compounds: {
      type: 'ARRAY',
      description:
        'Every word containing at least one Kanji from the blurbs, strictly in exact order of appearance.',
      items: {
        type: 'OBJECT',
        properties: {
          compound: { type: 'STRING' },
          reading: { type: 'STRING', description: 'Contextual reading purely in hiragana.' },
          meaning: { type: 'STRING', description: 'Concise English definition.' },
        },
        required: ['compound', 'reading', 'meaning'],
      },
    },
  },
  required: ['blurbs', 'compounds'],
};

const SYSTEM_INSTRUCTION =
  'You are an expert Japanese manga OCR engine and literary translator.\n' +
  '1. READING ORDER (CRITICAL): Read panels strictly top-right -> left across row -> top-to-bottom down the page. Inside each panel, read speech/narration bubbles rightmost -> leftmost. Inside each vertical bubble, read columns rightmost -> leftmost, top -> bottom. Omit tiny furigana ruby text and pure kana SFX.\n' +
  '2. SENTENCE READINGS & INLINE FURIGANA: For every blurb, output both "furigana" (inline 漢字[かんじ] ruby notation on every Kanji/compound ONLY, keeping kana/katakana/punctuation outside brackets) and "reading" (the full sentence converted cleanly into hiragana; keep katakana loanwords and punctuation; add natural word/phrase spaces; ZERO kanji and ZERO romaji).\n' +
  '3. COMPLETE COMPOUNDS COVERAGE: Walk through blurb #1, #2, ... sequentially from first character to last and extract EVERY word containing at least one Kanji—all 2+ kanji jukugo, kanji+okurigana verbs/adjectives, names, and standalone kanji words—without skipping any. Every Kanji in "blurbs" must be represented in "compounds" in exact appearance order.\n' +
  '4. TRANSLATOR NUANCE NOTES: Write "notes" strictly in ENGLISH like a concise editorial translator footnote when there is genuine Japanese literary, cultural, archaic, dialectal, idiomatic, or register nuance (e.g., Kansai dialect, classical grammar, ateji, subtle keigo shift, or literary allusion). Cite ALL Japanese examples strictly in hiragana/kanji—NEVER use romaji anywhere in notes. Never write stilted phrasing like "Uses X to show..." or plot recaps. If a line is straightforward everyday Japanese, strictly return "".';

const SYSTEM_INSTRUCTION_ACCURATE =
  'You are an expert Japanese manga OCR engine and literary translator.\n' +
  '1. READING ORDER & BOUNDARIES (CRITICAL): Divide the page by visible panel borders/gutters into horizontal rows top -> bottom, and read panels rightmost -> leftmost across each row. Always finish EVERY speech/thought/narration bubble inside the current panel frame (rightmost -> leftmost, top -> bottom within that panel) BEFORE crossing the gutter into the next panel to the left. Inside each vertical bubble, read columns rightmost -> leftmost, top -> bottom. Keep separate bubbles separate—never merge two speakers. Ignore tiny ruby furigana alongside kanji and background kana SFX.\n' +
  '2. EXACT TRANSCRIPTION, INLINE FURIGANA & SENTENCE READINGS: Transcribe every character faithfully including punctuation (…, ！, ？). For every blurb, provide "furigana" using inline 漢字[かんじ] ruby brackets strictly around each Kanji/compound (e.g. 貴様[きさま]、開[ひら]いたな！) AND "reading" as the complete sentence in hiragana matching exact contextual pronunciations (keep katakana loanwords and punctuation; ZERO kanji characters and ZERO romaji).\n' +
  '3. COMPLETE COMPOUNDS COVERAGE: Walk sequentially from the first character of blurb #1 through the last blurb and extract EVERY word containing at least one Kanji—all 2+ kanji jukugo, kanji+okurigana verbs/adjectives/adverbs, proper names, and standalone 1-kanji nouns/pronouns/verbs (e.g. 俺, 書, 本)—without skipping a single Kanji. Double-check that EVERY Kanji appearing in "blurbs" is covered in "compounds" in exact reading order.\n' +
  '4. TRANSLATOR NUANCE NOTES: Write "notes" strictly in natural ENGLISH like a concise editorial translator footnote whenever there is genuine Japanese register/pronoun nuance (e.g., おれ, きさま), sentence-ending particle tone (e.g., 〜ぞ, 〜な, 〜だろ), dialect, archaic/classical grammar, proverb/idiom, wordplay, or cultural context. Cite ALL Japanese terms strictly in hiragana/kanji—NEVER romaji. Return "" only for bare interjections or completely neutral fragments.';

const IMAGE_PROMPT =
  'Read every bubble on this manga page in strict R->L, top->bottom panel order. Return "blurbs" (japanese, inline 漢字[かんじ] furigana, full hiragana reading with zero kanji/romaji, natural English translation, concise English literary/cultural notes with hiragana/kanji citations or "", and [ymin, xmin, ymax, xmax] box) and extract ALL Kanji words/compounds sequentially into "compounds".';

const IMAGE_PROMPT_ACCURATE =
  'Carefully inspect all panel borders, gutters, and vertical/horizontal speech bubbles in strict R->L, top->bottom manga order (ignoring small ruby furigana and background SFX, keeping separate bubbles separate). Return "blurbs" (exact japanese, inline 漢字[かんじ] furigana, complete hiragana reading with zero kanji/romaji, natural English translation matching speaker tone, insightful English translator notes with hiragana/kanji citations whenever nuance/idiom/register exists or "", and [ymin, xmin, ymax, xmax] box) and extract EVERY Kanji word, verb, adjective, and standalone Kanji word sequentially into "compounds".';

const NOTE_PREFIX_REGEX = /^(?:translator(?:'s)?\s+note|note|nuance|context)\s*[:：\-]\s*/i;
const FILLER_NOTE_REGEX =
  /^(?:none\.?|n\/a\.?|null|straightforward(?: everyday japanese)?\.?|there are )?(?:no (?:special |notable |specific |particular )?(?:japanese )?(?:(?:linguistic|literary|cultural|regional|register)(?: (?:or|and) (?:linguistic|literary|cultural|regional|register))* )?nuances?(?: or (?:cultural )?context)?(?: in this line| detected| found| provided| needed| here)?\.?|nothing (?:notable|special)\.?|-|—)$/i;

const KANJI_CHAR_REGEX = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/;
const KANJI_SEQUENCE_REGEX = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]+/;
const KANJI_RUNS_GLOBAL_REGEX = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]+/g;
const HIRAGANA_CHAR_REGEX = /[\u3041-\u3096]/;

export const SCAN_MODE_CONFIGS: Record<ScanMode, ScanModeConfig> = {
  fast: {
    imageModels: [
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-3.5-flash',
      'gemini-3-flash-preview',
      'gemini-3.5-flash-lite',
    ],
    textModels: [
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-3.5-flash',
      'gemini-3-flash-preview',
      'gemini-3.5-flash-lite',
    ],
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    systemInstruction: SYSTEM_INSTRUCTION,
    imagePrompt: IMAGE_PROMPT,
    thinkingByPrefix: [
      { prefix: 'gemini-4-neon', level: 'LOW' },
      { prefix: 'gemini-4-hydrogen', level: 'LOW' },
      { prefix: 'gemini-3.5-flash-lite', level: 'LOW' },
      { prefix: 'gemini-3.5-flash', level: 'LOW' },
      { prefix: 'gemini-3-flash-preview', level: 'MINIMAL' },
    ],
    timeoutsByPrefix: [],
    defaultTimeoutMs: 14000,
  },
  accurate: {
    imageModels: [
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.5-flash',
      'gemini-3-flash-preview',
    ],
    textModels: [
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.5-flash',
      'gemini-3-flash-preview',
    ],
    mediaResolution: 'MEDIA_RESOLUTION_ULTRA_HIGH',
    systemInstruction: SYSTEM_INSTRUCTION_ACCURATE,
    imagePrompt: IMAGE_PROMPT_ACCURATE,
    thinkingByPrefix: [
      { prefix: 'gemini-4-neon', level: 'MEDIUM' },
      { prefix: 'gemini-4-hydrogen', level: 'MEDIUM' },
      { prefix: 'gemini-3.8-flash', level: 'LOW' },
      { prefix: 'gemini-3.5-flash-lite', level: 'MEDIUM' },
      { prefix: 'gemini-3.5-flash', level: 'LOW' },
      { prefix: 'gemini-3-flash-preview', level: 'LOW' },
    ],
    timeoutsByPrefix: [
      { prefix: 'gemini-4-neon', timeoutMs: 28000 },
      { prefix: 'gemini-4-hydrogen', timeoutMs: 22000 },
      { prefix: 'gemini-3.8-flash', timeoutMs: 22000 },
      { prefix: 'gemini-3.5-flash', timeoutMs: 18000 },
      { prefix: 'gemini-3-flash-preview', timeoutMs: 16000 },
    ],
    defaultTimeoutMs: 22000,
  },
};

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number = 14000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isKanjiChar(ch: string | undefined): boolean {
  return Boolean(ch && KANJI_CHAR_REGEX.test(ch));
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

/**
 * Counts standalone occurrences of a 1-kanji word without matching inside multi-kanji compounds.
 */
export function countStandaloneKanjiOccurrences(orderedText: string, char: string): number {
  if (!orderedText || char.length !== 1) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = orderedText.indexOf(char, pos)) !== -1) {
    const prev = pos > 0 ? orderedText[pos - 1] : undefined;
    const next = pos + 1 < orderedText.length ? orderedText[pos + 1] : undefined;
    if (!isKanjiChar(prev) && !isKanjiChar(next)) {
      count += 1;
    }
    pos += 1;
  }
  return count;
}

export function findPositionInDialogue(orderedText: string, word: string): number {
  if (!orderedText || !word) return Number.MAX_SAFE_INTEGER;
  const exact = orderedText.indexOf(word);
  if (exact !== -1) return exact;

  // Fallback for lemmatized verbs/adjectives (e.g. 戦う matching 戦った or 見る matching 見た)
  const kanjiStem = word.match(KANJI_SEQUENCE_REGEX)?.[0];
  if (kanjiStem) {
    let searchPos = 0;
    let firstStemIdx = Number.MAX_SAFE_INTEGER;
    while ((searchPos = orderedText.indexOf(kanjiStem, searchPos)) !== -1) {
      if (firstStemIdx === Number.MAX_SAFE_INTEGER) {
        firstStemIdx = searchPos;
      }
      const prev = searchPos > 0 ? orderedText[searchPos - 1] : undefined;
      const afterPos = searchPos + kanjiStem.length;
      const next = afterPos < orderedText.length ? orderedText[afterPos] : undefined;
      // Prefer occurrence not embedded inside another multi-kanji compound
      if (!isKanjiChar(prev) && !isKanjiChar(next)) {
        if (next && HIRAGANA_CHAR_REGEX.test(next)) {
          return searchPos;
        }
        return searchPos;
      }
      searchPos += kanjiStem.length;
    }
    return firstStemIdx;
  }

  return Number.MAX_SAFE_INTEGER;
}

function cleanDictionaryReading(raw: string): string {
  return katakanaToHiragana(raw.replace(/[.\-]/g, '').trim());
}

function buildBackfillCompoundMetadata(run: string): { reading: string; meaning: string } {
  if (run.length === 1) {
    const details = lookupKanji(run);
    const firstReading = details.kunyomi[0] || details.onyomi[0] || '';
    const reading = firstReading ? cleanDictionaryReading(firstReading) : '—';
    const meaning = details.meanings.slice(0, 2).join(', ') || 'No definition';
    return { reading: reading || '—', meaning };
  }

  const charReadings: string[] = [];
  let allResolved = true;
  for (const ch of run) {
    const details = lookupKanji(ch);
    const raw = details.onyomi[0] || details.kunyomi[0] || '';
    const cleaned = raw ? cleanDictionaryReading(raw) : '';
    if (!cleaned) {
      allResolved = false;
      break;
    }
    charReadings.push(cleaned);
  }

  return {
    reading: allResolved && charReadings.length > 0 ? charReadings.join('') : '—',
    meaning: 'Compound word',
  };
}

function parseJsonObjectStrict(jsonText: string): Record<string, any> {
  const candidates: string[] = [jsonText];
  const fenced =
    jsonText.match(/```json\s*([\s\S]*?)\s*```/i) ||
    jsonText.match(/```\s*([\s\S]*?)\s*```/);
  if (fenced?.[1]) {
    candidates.push(fenced[1]);
  }
  const firstBrace = jsonText.indexOf('{');
  const lastBrace = jsonText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(jsonText.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      // Try next JSON extraction candidate
    }
  }

  throw new Error('Malformed JSON response from scan model.');
}

export function parseGeminiScanResponse(jsonText: string): ExtractedScanData {
  const parsed = parseJsonObjectStrict(jsonText);

  // 1. Pre-parse compound hints so furigana alignment can leverage exact compound readings
  const rawCompounds = Array.isArray(parsed.compounds) ? parsed.compounds : [];
  const compoundHints = rawCompounds
    .filter((item: any) => item && (item.compound || item.word))
    .map((item: any) => ({
      compound: String(item.compound || item.word || '').trim(),
      reading: String(item.reading || item.hiragana || '').trim(),
    }));

  // 2. Process blurbs first (canonical R->L, top-to-bottom order)
  const rawBlurbs = Array.isArray(parsed.blurbs) ? parsed.blurbs : [];
  const blurbs: DialogueBlurb[] = [];
  let blurbIndex = 0;

  for (const item of rawBlurbs) {
    if (!item) continue;
    const japanese = String(item.japanese || item.text || item.original || '').trim();
    const rawFurigana = String(item.furigana || item.ruby || '').trim();
    let reading = String(item.reading || item.hiragana || '').trim();
    const translation = String(item.translation || item.english || '').trim();
    const strippedNotes = String(item.notes || item.explanation || item.subtleties || '')
      .trim()
      .replace(NOTE_PREFIX_REGEX, '')
      .trim();
    const notes = FILLER_NOTE_REGEX.test(strippedNotes) ? '' : strippedNotes;

    let box: [number, number, number, number] | undefined;
    if (Array.isArray(item.box) && item.box.length === 4) {
      const nums = item.box.map((n: any) => Math.max(0, Math.min(1000, Number(n))));
      if (nums.every((n: number) => Number.isFinite(n)) && nums[2] > nums[0] && nums[3] > nums[1]) {
        box = [nums[0], nums[1], nums[2], nums[3]];
      }
    }

    if (japanese || translation) {
      const ruby =
        (rawFurigana ? parseRubyNotation(rawFurigana, japanese) : null) ||
        (japanese && reading ? alignFurigana(japanese, reading, compoundHints) : null);

      if (ruby && (!reading || KANJI_CHAR_REGEX.test(reading))) {
        reading = rubySegmentsToPlainReading(ruby);
      }

      blurbs.push({
        orderIndex: blurbIndex++,
        japanese,
        ...(reading ? { reading } : {}),
        ...(ruby ? { ruby } : {}),
        translation,
        notes,
        ...(box ? { box } : {}),
      });
    }
  }

  // 3. Derive individual Kanji deterministically from ordered blurbs
  const orderedDialogueText = blurbs.map((b) => b.japanese).join('');
  let rawKanjiFallback = '';
  if (Array.isArray(parsed.kanji_in_order)) {
    rawKanjiFallback = parsed.kanji_in_order.map(String).join('');
  }
  const individual = extractKanji(orderedDialogueText || rawKanjiFallback);

  // 4. Process compounds and sort deterministically by first appearance in orderedDialogueText
  const compoundsMap: Record<
    string,
    ScannedCompoundItem & { firstPos: number; modelIndex: number }
  > = {};
  const coveredKanji = new Set<string>();
  let modelOrder = 0;

  for (const item of rawCompounds) {
    if (!item) continue;
    const word = String(item.compound || item.word || '').trim();
    if (!word || !KANJI_SEQUENCE_REGEX.test(word)) {
      continue;
    }

    const reading = String(item.reading || item.hiragana || '').trim();
    const meaning = String(item.meaning || '').trim();

    for (const ch of word) {
      if (isKanjiChar(ch)) {
        coveredKanji.add(ch);
      }
    }

    if (compoundsMap[word]) {
      compoundsMap[word].countOnPage += 1;
    } else {
      const firstPos = findPositionInDialogue(orderedDialogueText, word);
      const textCount = orderedDialogueText
        ? word.length >= 2
          ? countOccurrences(orderedDialogueText, word)
          : countStandaloneKanjiOccurrences(orderedDialogueText, word)
        : 0;
      compoundsMap[word] = {
        compound: word,
        reading: reading || '—',
        meaning: meaning || 'No definition',
        countOnPage: textCount > 0 ? textCount : 1,
        orderIndex: modelOrder,
        firstPos,
        modelIndex: modelOrder++,
      };
    }
  }

  // 4. Deterministic KANJIDIC backfill for any Kanji run in blurbs missed in compounds
  if (orderedDialogueText) {
    const runs = orderedDialogueText.match(KANJI_RUNS_GLOBAL_REGEX) || [];
    for (const run of runs) {
      let anyCovered = false;
      for (const ch of run) {
        if (coveredKanji.has(ch)) {
          anyCovered = true;
          break;
        }
      }
      if (anyCovered || compoundsMap[run]) {
        continue;
      }

      const meta = buildBackfillCompoundMetadata(run);
      const textCount =
        run.length >= 2
          ? countOccurrences(orderedDialogueText, run)
          : countStandaloneKanjiOccurrences(orderedDialogueText, run);

      compoundsMap[run] = {
        compound: run,
        reading: meta.reading,
        meaning: meta.meaning,
        countOnPage: textCount > 0 ? textCount : 1,
        orderIndex: modelOrder,
        firstPos: findPositionInDialogue(orderedDialogueText, run),
        modelIndex: modelOrder++,
      };
      for (const ch of run) {
        if (isKanjiChar(ch)) {
          coveredKanji.add(ch);
        }
      }
    }
  }

  const sortedCompounds: ScannedCompoundItem[] = Object.values(compoundsMap)
    .sort((a, b) => {
      if (a.firstPos !== b.firstPos) return a.firstPos - b.firstPos;
      return a.modelIndex - b.modelIndex;
    })
    .map((item, idx) => ({
      compound: item.compound,
      reading: item.reading,
      meaning: item.meaning,
      countOnPage: item.countOnPage,
      orderIndex: idx,
    }));

  return {
    individual,
    compounds: sortedCompounds,
    blurbs,
  };
}

function buildGenerationConfig(model: string, modeConfig: ScanModeConfig) {
  const config: Record<string, any> = {
    responseMimeType: 'application/json',
    responseSchema: SCAN_RESPONSE_SCHEMA,
  };

  const thinkingRule = modeConfig.thinkingByPrefix.find((entry) =>
    model.startsWith(entry.prefix)
  );
  if (thinkingRule) {
    config.thinkingConfig = { thinkingLevel: thinkingRule.level };
  }

  return config;
}

function getTimeoutForModel(
  model: string,
  modeConfig: ScanModeConfig,
  timeoutOverrideMs?: number
): number {
  if (typeof timeoutOverrideMs === 'number' && timeoutOverrideMs > 0) {
    return timeoutOverrideMs;
  }
  const match = modeConfig.timeoutsByPrefix.find((entry) => model.startsWith(entry.prefix));
  return match ? match.timeoutMs : modeConfig.defaultTimeoutMs;
}

interface ImagePayload {
  base64: string;
  mimeType: string;
}

function buildUserParts(
  promptText: string,
  imageInput: ImagePayload | undefined,
  includeMediaResolution: boolean,
  mediaResolution: MediaResolutionLevel
): any[] {
  if (!imageInput) {
    return [{ text: promptText }];
  }
  const imagePart: Record<string, any> = {
    inlineData: {
      mimeType: imageInput.mimeType,
      data: imageInput.base64,
    },
  };
  if (includeMediaResolution) {
    imagePart.mediaResolution = { level: mediaResolution };
  }
  return [imagePart, { text: promptText }];
}

async function callGeminiWithFallback(
  models: string[],
  promptText: string,
  modeConfig: ScanModeConfig,
  options?: {
    imageInput?: ImagePayload;
    timeoutOverrideMs?: number;
  }
): Promise<ExtractedScanData> {
  const apiKey = await getApiKey();
  const candidateModels = getAvailableModels(apiKey, models);
  const imageInput = options?.imageInput;

  let lastRealError: any = null;
  let lastPaidQuotaError: any = null;
  let emptyCandidate: ExtractedScanData | null = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const model = candidateModels[i];
    const timeoutMs = getTimeoutForModel(model, modeConfig, options?.timeoutOverrideMs);
    let includeMediaResolution = Boolean(imageInput);

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const body = {
          systemInstruction: {
            parts: [{ text: modeConfig.systemInstruction }],
          },
          contents: [
            {
              role: 'user',
              parts: buildUserParts(
                promptText,
                imageInput,
                includeMediaResolution,
                modeConfig.mediaResolution
              ),
            },
          ],
          generationConfig: buildGenerationConfig(model, modeConfig),
        };

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
          timeoutMs
        );

        if (response.ok) {
          const json = await response.json();
          const candidate = json?.candidates?.[0];
          const finishReason = candidate?.finishReason;

          if (
            finishReason === 'SAFETY' ||
            finishReason === 'PROHIBITED_CONTENT' ||
            finishReason === 'BLOCKLIST'
          ) {
            throw new Error('This page triggered the AI safety filter and could not be read.');
          }

          const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
          const text = parts
            .filter((p: any) => typeof p?.text === 'string' && !p?.thought)
            .map((p: any) => p.text)
            .join('')
            .trim();

          if (!text || (finishReason && finishReason !== 'STOP')) {
            throw new Error(`Model ${model} returned an incomplete response.`);
          }

          const parsed = parseGeminiScanResponse(text);
          if (
            imageInput &&
            parsed.blurbs.length === 0 &&
            parsed.compounds.length === 0 &&
            i < candidateModels.length - 1
          ) {
            if (!emptyCandidate) {
              emptyCandidate = parsed;
            }
            lastRealError = new Error(`Model ${model} found no dialogue on this image.`);
            break;
          }

          return parsed;
        }

        const errJson = await response.json().catch(() => null);
        const msg = errJson?.error?.message || `Status ${response.status}`;

        if (
          response.status === 401 ||
          response.status === 403 ||
          (response.status === 400 && /api.?key/i.test(msg))
        ) {
          throw new Error('Invalid or unauthorized Gemini API key. Check your key in "Key".');
        }

        if (
          includeMediaResolution &&
          response.status === 400 &&
          /media.?resolution/i.test(msg)
        ) {
          includeMediaResolution = false;
          continue;
        }

        if (isPaidTierQuotaZeroError(response.status, msg)) {
          markModelUnavailable(apiKey, model);
          lastPaidQuotaError = new Error(msg);
          break;
        }

        if (response.status === 429) {
          lastRealError = new Error('Free-tier rate limit reached. Wait a few seconds and try again.');
        } else if (response.status === 503) {
          lastRealError = new Error('Gemini servers are busy right now. Please try again shortly.');
        } else {
          lastRealError = new Error(msg);
        }
        break;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          lastRealError = new Error(
            `Scan timed out (>${Math.round(timeoutMs / 1000)}s). Try cropping closer or checking connection.`
          );
        } else {
          if (
            err?.message?.includes('API key') ||
            err?.message?.includes('safety filter')
          ) {
            throw err;
          }
          lastRealError = err;
        }
        break;
      }
    }
  }

  if (emptyCandidate) {
    return emptyCandidate;
  }

  throw lastRealError || lastPaidQuotaError || new Error('Could not analyze manga content.');
}

export async function scanMangaImage(
  base64Image: string,
  mimeType: string = 'image/jpeg',
  mode: ScanMode = 'accurate'
): Promise<ExtractedScanData> {
  const modeConfig = SCAN_MODE_CONFIGS[mode];
  return callGeminiWithFallback(modeConfig.imageModels, modeConfig.imagePrompt, modeConfig, {
    imageInput: {
      base64: base64Image,
      mimeType,
    },
  });
}

/**
 * Extracts individual Kanji and compounds from directly pasted or typed Japanese text.
 */
export async function scanMangaText(
  text: string,
  mode: ScanMode = 'accurate'
): Promise<ExtractedScanData> {
  const modeConfig = SCAN_MODE_CONFIGS[mode];
  const prompt =
    `Analyze this Japanese manga text in exact reading order:\n"""\n${text}\n"""\n` +
    'Return "blurbs" (japanese, inline 漢字[かんじ] furigana, full hiragana reading with zero kanji/romaji, natural English translation, concise English literary/cultural notes in hiragana/kanji or "", [0,0,0,0] box) and ALL Kanji words sequentially in "compounds".';

  try {
    return await callGeminiWithFallback(modeConfig.textModels, prompt, modeConfig, {
      timeoutOverrideMs: mode === 'fast' ? FAST_TEXT_TIMEOUT_MS : undefined,
    });
  } catch (err: any) {
    if (err?.message?.includes('API key') || err?.message?.includes('safety filter')) {
      throw err;
    }
  }

  // Offline / transient network fallback
  const individual = extractKanji(text);
  const compoundMatches = text.match(/[\u4E00-\u9FAF\u3400-\u4DBF]{2,}/g) || [];
  const compoundsMap: Record<string, ScannedCompoundItem> = {};
  let idx = 0;
  for (const c of compoundMatches) {
    if (compoundsMap[c]) {
      compoundsMap[c].countOnPage += 1;
    } else {
      compoundsMap[c] = {
        compound: c,
        reading: '—',
        meaning: 'Compound word',
        countOnPage: 1,
        orderIndex: idx++,
      };
    }
  }

  const fallbackBlurbs: DialogueBlurb[] = text.trim()
    ? [
        {
          orderIndex: 0,
          japanese: text.trim(),
          translation: 'Offline raw text (Connect to internet for AI translation)',
          notes: '',
        },
      ]
    : [];

  return {
    individual,
    compounds: Object.values(compoundsMap),
    blurbs: fallbackBlurbs,
  };
}
