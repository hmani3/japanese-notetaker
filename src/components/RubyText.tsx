import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { RubySegment } from '../types';
import { buildRubySegments, CompoundReadingHint } from '../utils/furigana';

interface RubyTextProps {
  japanese: string;
  reading?: string;
  ruby?: RubySegment[];
  compounds?: CompoundReadingHint[];
}

type DisplayUnit =
  | { kind: 'ruby'; base: string; reading: string }
  | { kind: 'plain'; text: string }
  | { kind: 'break' };

export const RubyText: React.FC<RubyTextProps> = ({
  japanese,
  reading,
  ruby,
  compounds,
}) => {
  const segments = useMemo(
    () => buildRubySegments(japanese, reading, ruby, compounds),
    [japanese, reading, ruby, compounds]
  );

  const units = useMemo<DisplayUnit[] | null>(() => {
    if (!segments) return null;
    const hasAnyRuby = segments.some((s) => Boolean(s.reading));
    if (!hasAnyRuby) return null;

    const list: DisplayUnit[] = [];
    for (const seg of segments) {
      if (seg.reading) {
        list.push({ kind: 'ruby', base: seg.text, reading: seg.reading });
      } else {
        for (const ch of seg.text) {
          if (ch === '\n') {
            list.push({ kind: 'break' });
          } else {
            list.push({ kind: 'plain', text: ch });
          }
        }
      }
    }
    return list;
  }, [segments]);

  if (!units) {
    const pureKana = segments !== null;
    return (
      <View accessibilityLabel={japanese}>
        <Text style={styles.fallbackJapanese}>{japanese}</Text>
        {!pureKana && reading ? <Text style={styles.fallbackReading}>{reading}</Text> : null}
      </View>
    );
  }

  return (
    <View testID="ruby-text-container" style={styles.rubyContainer} accessibilityLabel={japanese}>
      {units.map((unit, idx) => {
        if (unit.kind === 'break') {
          return <View key={`br-${idx}`} style={styles.lineBreak} />;
        }
        if (unit.kind === 'ruby') {
          return (
            <View key={`r-${idx}`} testID="ruby-unit" style={styles.rubyUnit}>
              <Text testID="ruby-reading" style={styles.rubyReading} numberOfLines={1}>
                {unit.reading}
              </Text>
              <Text testID="ruby-base" style={styles.rubyBase} numberOfLines={1}>
                {unit.base}
              </Text>
            </View>
          );
        }
        return (
          <View key={`p-${idx}`} style={styles.plainUnit}>
            <Text style={styles.rubyReadingSpacer} aria-hidden={true}>
              {' '}
            </Text>
            <Text style={styles.rubyBase}>{unit.text}</Text>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  rubyContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    rowGap: 4,
  },
  rubyUnit: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 1,
  },
  plainUnit: {
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  rubyReading: {
    fontSize: 10,
    lineHeight: 13,
    color: '#EB8F9B',
    fontWeight: '600',
    textAlign: 'center',
  },
  rubyReadingSpacer: {
    fontSize: 10,
    lineHeight: 13,
    opacity: 0,
  },
  rubyBase: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
    color: '#FFF',
    textAlign: 'center',
  },
  lineBreak: {
    width: '100%',
    height: 2,
  },
  fallbackJapanese: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFF',
    lineHeight: 22,
  },
  fallbackReading: {
    fontSize: 13,
    color: '#EB8F9B',
    lineHeight: 19,
    marginTop: 4,
  },
});
