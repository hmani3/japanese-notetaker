import { useCallback, useEffect, useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';

/**
 * Shared clipboard hook providing temporary visual "Copied" state per row/item key.
 */
export function useCopyFeedback(durationMs: number = 1400) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copyText = useCallback(
    async (text: string, key: string = text) => {
      if (!text) return;
      try {
        await Clipboard.setStringAsync(text);
        setCopiedKey(key);
        if (timerRef.current) {
          clearTimeout(timerRef.current);
        }
        timerRef.current = setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, durationMs);
      } catch {
        // Ignore clipboard errors gracefully
      }
    },
    [durationMs]
  );

  return { copiedKey, copyText };
}
