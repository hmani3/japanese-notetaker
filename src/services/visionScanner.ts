import AsyncStorage from '@react-native-async-storage/async-storage';
import { DialogueBlurb, ExtractedScanData, ScanMode, ScannedCompoundItem } from '../types';
import { extractKanji } from './kanjiExtractor';

const API_KEY_STORAGE = '@manga_kanji_gemini_key';
const DEFAULT_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY || '';
const FAST_TIMEOUT_MS = 12000;
const FAST_FALLBACK_TIMEOUT_MS = 14000;
const ACCURATE_TIMEOUT_MS = 22000;
const ACCURATE_FALLBACK_TIMEOUT_MS = 16000;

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
        required: ['japanese', 'reading', 'translation', 'notes', 'box'],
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
  '2. SENTENCE READINGS: For every blurb, write "reading" as the full sentence converted cleanly into hiragana (keep katakana loanwords and punctuation; add natural word/phrase spaces; ZERO kanji and ZERO romaji).\n' +
  '3. COMPLETE COMPOUNDS COVERAGE: Walk through blurb #1, #2, ... sequentially from first character to last and extract EVERY word containing at least one Kanji—all 2+ kanji jukugo, kanji+okurigana verbs/adjectives, names, and standalone kanji words—without skipping any. Every Kanji in "blurbs" must be represented in "compounds" in exact appearance order.\n' +
  '4. TRANSLATOR NUANCE NOTES: Write "notes" strictly in ENGLISH like a concise editorial translator footnote when there is genuine Japanese literary, cultural, archaic, dialectal, idiomatic, or register nuance (e.g., Kansai dialect, classical grammar, ateji, subtle keigo shift, or literary allusion). Cite ALL Japanese examples strictly in hiragana/kanji—NEVER use romaji anywhere in notes. Never write stilted phrasing like "Uses X to show..." or plot recaps. If a line is straightforward everyday Japanese, strictly return "".';

const SYSTEM_INSTRUCTION_ACCURATE =
  'You are an expert Japanese manga OCR engine and literary translator.\n' +
  '1. READING ORDER (CRITICAL): Carefully inspect panel gutters and read strictly top-right -> left across row -> top-to-bottom down the page. Inside each panel, read speech/narration bubbles rightmost -> leftmost. Inside each vertical bubble, read columns rightmost -> leftmost, top -> bottom. Ignore tiny ruby furigana alongside kanji and pure kana SFX.\n' +
  '2. SENTENCE READINGS: For every blurb, write "reading" as the full sentence converted cleanly into hiragana (keep katakana loanwords and punctuation; add natural word/phrase spaces; ZERO kanji and ZERO romaji).\n' +
  '3. COMPLETE COMPOUNDS COVERAGE: Walk sequentially from the first character of blurb #1 through the last blurb and extract EVERY word containing at least one Kanji—all 2+ kanji jukugo, kanji+okurigana verbs/adjectives, names, and standalone 1-kanji words—without skipping any Kanji. Double-check every Kanji in "blurbs" appears in "compounds" in exact reading order.\n' +
  '4. TRANSLATOR NUANCE NOTES: Write "notes" strictly in ENGLISH like a concise editorial translator footnote whenever there is genuine Japanese register/pronoun nuance (e.g., おれ, おまえ, きさま), sentence-ending particle tone (e.g., 〜ぞ, 〜とはな), dialect, archaic/classical grammar, idiom, wordplay, or cultural/literary context. Cite ALL Japanese terms strictly in hiragana/kanji—NEVER romaji. Return "" only for bare interjections or completely neutral fragments.';

const IMAGE_PROMPT =
  'Read every bubble on this manga page in strict R->L, top->bottom panel order. Return "blurbs" (japanese, full hiragana reading with zero kanji/romaji, natural English translation, concise English literary/cultural notes with hiragana/kanji citations or "", and [ymin, xmin, ymax, xmax] box) and extract ALL Kanji words/compounds sequentially into "compounds".';

const IMAGE_PROMPT_ACCURATE =
  'Carefully inspect all panels and vertical/horizontal bubbles in strict R->L, top->bottom order (ignoring small ruby furigana). Return "blurbs" (japanese, full hiragana reading with zero kanji/romaji, natural English translation, insightful English translator notes with hiragana/kanji examples whenever nuance/register exists or "", and [ymin, xmin, ymax, xmax] box) and extract EVERY Kanji word/compound sequentially into "compounds".';

const FILLER_NOTE_REGEX =
  /^(none\.?|n\/a\.?|null|straightforward( everyday japanese)?\.?|there are )?(no (special |notable |specific |particular )?(japanese )?(linguistic|literary|cultural )?nuances?( or cultural context)?( in this line| detected| found| provided| needed| here)?\.?|nothing (notable|special)\.?|-|—)$/i;

const KANJI_CHAR_REGEX = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/;
const KANJI_SEQUENCE_REGEX = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]+/;
const HIRAGANA_CHAR_REGEX = /[\u3041-\u3096]/;

interface ScanModeConfig {
  imageModels: string[];
  textModels: string[];
  systemInstruction: string;
  imagePrompt: string;
  thinkingByPrefix: { prefix: string; level: 'MINIMAL' | 'LOW' | 'MEDIUM' }[];
  defaultTimeoutMs: number;
  slowFallbackTimeoutMs: number;
}

const SCAN_MODE_CONFIGS: Record<ScanMode, ScanModeConfig> = {
  fast: {
    imageModels: [
      'gemini-3-flash-preview',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.6-flash',
    ],
    textModels: ['gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    systemInstruction: SYSTEM_INSTRUCTION,
    imagePrompt: IMAGE_PROMPT,
    thinkingByPrefix: [
      { prefix: 'gemini-3-flash-preview', level: 'MINIMAL' },
      { prefix: 'gemini-3.6-flash', level: 'MINIMAL' },
      { prefix: 'gemini-3.5-flash-lite', level: 'LOW' },
      { prefix: 'gemini-3.1-flash-lite', level: 'LOW' },
      { prefix: 'gemini-3.8-flash', level: 'LOW' },
    ],
    defaultTimeoutMs: FAST_TIMEOUT_MS,
    slowFallbackTimeoutMs: FAST_FALLBACK_TIMEOUT_MS,
  },
  accurate: {
    imageModels: [
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.1-flash-lite',
      'gemini-3.6-flash',
    ],
    textModels: ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
    systemInstruction: SYSTEM_INSTRUCTION_ACCURATE,
    imagePrompt: IMAGE_PROMPT_ACCURATE,
    thinkingByPrefix: [
      { prefix: 'gemini-3.5-flash-lite', level: 'MEDIUM' },
      { prefix: 'gemini-3-flash-preview', level: 'LOW' },
      { prefix: 'gemini-3.1-flash-lite', level: 'MEDIUM' },
      { prefix: 'gemini-3.6-flash', level: 'MINIMAL' },
      { prefix: 'gemini-3.8-flash', level: 'LOW' },
    ],
    defaultTimeoutMs: ACCURATE_TIMEOUT_MS,
    slowFallbackTimeoutMs: ACCURATE_FALLBACK_TIMEOUT_MS,
  },
};

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number = FAST_TIMEOUT_MS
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
function countStandaloneKanjiOccurrences(orderedText: string, char: string): number {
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

function findPositionInDialogue(orderedText: string, word: string): number {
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

function parseGeminiScanResponse(jsonText: string): ExtractedScanData {
  let parsed: any = {};
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    const match =
      jsonText.match(/```json\s*([\s\S]*?)\s*```/) ||
      jsonText.match(/```\s*([\s\S]*?)\s*```/);
    if (match) {
      try {
        parsed = JSON.parse(match[1]);
      } catch {
        parsed = {};
      }
    }
  }

  // 1. Process blurbs first (canonical R->L, top-to-bottom order)
  const rawBlurbs = Array.isArray(parsed.blurbs) ? parsed.blurbs : [];
  const blurbs: DialogueBlurb[] = [];
  let blurbIndex = 0;

  for (const item of rawBlurbs) {
    if (!item) continue;
    const japanese = String(item.japanese || item.text || item.original || '').trim();
    const reading = String(item.reading || item.hiragana || '').trim();
    const translation = String(item.translation || item.english || '').trim();
    const rawNotes = String(item.notes || item.explanation || item.subtleties || '').trim();
    const notes = FILLER_NOTE_REGEX.test(rawNotes) ? '' : rawNotes;

    let box: [number, number, number, number] | undefined;
    if (Array.isArray(item.box) && item.box.length === 4) {
      const nums = item.box.map((n: any) => Math.max(0, Math.min(1000, Number(n))));
      if (nums.every((n: number) => Number.isFinite(n)) && nums[2] > nums[0] && nums[3] > nums[1]) {
        box = [nums[0], nums[1], nums[2], nums[3]];
      }
    }

    if (japanese || translation) {
      blurbs.push({
        orderIndex: blurbIndex++,
        japanese,
        ...(reading ? { reading } : {}),
        translation,
        notes,
        ...(box ? { box } : {}),
      });
    }
  }

  // 2. Derive individual Kanji deterministically from ordered blurbs
  const orderedDialogueText = blurbs.map((b) => b.japanese).join('');
  let rawKanjiFallback = '';
  if (Array.isArray(parsed.kanji_in_order)) {
    rawKanjiFallback = parsed.kanji_in_order.map(String).join('');
  }
  const individual = extractKanji(orderedDialogueText || rawKanjiFallback);

  // 3. Process compounds and sort deterministically by first appearance in orderedDialogueText
  const rawCompounds = Array.isArray(parsed.compounds) ? parsed.compounds : [];
  const compoundsMap: Record<
    string,
    ScannedCompoundItem & { firstPos: number; modelIndex: number }
  > = {};
  let modelOrder = 0;

  for (const item of rawCompounds) {
    if (!item) continue;
    const word = String(item.compound || item.word || '').trim();
    if (!word || !KANJI_SEQUENCE_REGEX.test(word)) {
      continue;
    }

    const reading = String(item.reading || item.hiragana || '').trim();
    const meaning = String(item.meaning || '').trim();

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

function getTimeoutForModel(model: string, modeConfig: ScanModeConfig): number {
  return model.startsWith('gemini-3.6-flash')
    ? modeConfig.slowFallbackTimeoutMs
    : modeConfig.defaultTimeoutMs;
}

async function callGeminiWithFallback(
  models: string[],
  userParts: any[],
  modeConfig: ScanModeConfig
): Promise<ExtractedScanData> {
  const apiKey = await getApiKey();
  let lastError: any = null;

  for (const model of models) {
    const timeoutMs = getTimeoutForModel(model, modeConfig);
    try {
      const body = {
        systemInstruction: {
          parts: [{ text: modeConfig.systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: userParts,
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
        const text =
          parts.find((p: any) => typeof p?.text === 'string' && !p?.thought)?.text || '';
        if (!text || (finishReason && finishReason !== 'STOP')) {
          throw new Error(`Model ${model} returned an incomplete response.`);
        }
        return parseGeminiScanResponse(text);
      } else {
        const errJson = await response.json().catch(() => null);
        const msg = errJson?.error?.message || `Status ${response.status}`;
        lastError = new Error(msg);

        if (
          response.status === 401 ||
          response.status === 403 ||
          (response.status === 400 && /api.?key/i.test(msg))
        ) {
          throw new Error('Invalid or unauthorized Gemini API key. Check your key in "Key".');
        }
        if (response.status === 429) {
          lastError = new Error('Free-tier rate limit reached. Wait a few seconds and try again.');
        } else if (response.status === 503) {
          lastError = new Error('Gemini servers are busy right now. Please try again shortly.');
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        lastError = new Error(
          `Scan timed out (>${Math.round(timeoutMs / 1000)}s). Try cropping closer or checking connection.`
        );
      } else {
        lastError = err;
        if (
          err?.message?.includes('API key') ||
          err?.message?.includes('safety filter')
        ) {
          throw err;
        }
      }
    }
  }

  throw lastError || new Error('Could not analyze manga content.');
}

export async function scanMangaImage(
  base64Image: string,
  mimeType: string = 'image/jpeg',
  mode: ScanMode = 'fast'
): Promise<ExtractedScanData> {
  const modeConfig = SCAN_MODE_CONFIGS[mode];
  return callGeminiWithFallback(
    modeConfig.imageModels,
    [
      {
        inlineData: {
          mimeType,
          data: base64Image,
        },
      },
      {
        text: modeConfig.imagePrompt,
      },
    ],
    modeConfig
  );
}

/**
 * Extracts individual Kanji and compounds from directly pasted or typed Japanese text.
 */
export async function scanMangaText(
  text: string,
  mode: ScanMode = 'fast'
): Promise<ExtractedScanData> {
  const modeConfig = SCAN_MODE_CONFIGS[mode];
  const prompt =
    `Analyze this Japanese manga text in exact reading order:\n"""\n${text}\n"""\n` +
    'Return "blurbs" (japanese, full hiragana reading with zero kanji/romaji, natural English translation, concise English literary/cultural notes in hiragana/kanji or "", [0,0,0,0] box) and ALL Kanji words sequentially in "compounds".';

  try {
    return await callGeminiWithFallback(
      modeConfig.textModels,
      [{ text: prompt }],
      modeConfig
    );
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
