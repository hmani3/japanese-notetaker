/**
 * Converts Katakana characters (ァ-ヶ) to Hiragana (ぁ-ゖ) for normalized reading search.
 */
export function katakanaToHiragana(text: string): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      result += String.fromCharCode(code - 0x60);
    } else {
      result += text[i];
    }
  }
  return result;
}

/**
 * Normalizes Japanese readings (katakana -> hiragana, strips KANJIDIC okurigana/affix markers)
 * while preserving spaces and case-insensitive English substring matching.
 */
export function normalizeJapaneseSearch(text: string): string {
  return katakanaToHiragana(text)
    .replace(/[.\-・]/g, '')
    .trim()
    .toLowerCase();
}
