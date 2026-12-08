import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Catalog, CompoundEntry, CompoundsCatalog, KanjiEntry, ScanStats } from '../types';
import { KanjiCard } from './KanjiCard';
import { CopyChip } from './CopyChip';
import { KanjiDetailModal } from './KanjiDetailModal';
import { DrawKanjiModal } from './DrawKanjiModal';
import { clearAllData } from '../services/storage';
import { getAllJishoKanji } from '../services/dictionary';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { confirmAction } from '../utils/alerts';
import {
  clearSavedScrollOffset,
  scheduleRestoreOffset,
  setSavedScrollOffset,
} from '../utils/scrollMemory';
import { normalizeJapaneseSearch } from '../utils/kanaSearch';

interface CatalogTabProps {
  isActive?: boolean;
  catalog: Catalog;
  compoundsCatalog: CompoundsCatalog;
  stats: ScanStats;
  onRefresh: () => void;
  onGoToScan: () => void;
}

type CatalogViewMode = 'individual' | 'compounds';
type KanjiScopeMode = 'catalog' | 'jisho';
type SortMode = 'frequency' | 'recent' | 'jlpt_or_length' | 'resemblance';

const SCROLL_KEY_CATALOG = 'catalog:kanji:catalog';
const SCROLL_KEY_JISHO = 'catalog:kanji:jisho';
const SCROLL_KEY_COMPOUNDS = 'catalog:compounds';

function filterAndSortKanji(
  source: KanjiEntry[],
  scope: KanjiScopeMode,
  searchQuery: string,
  sortMode: SortMode,
  resemblanceRankMap: Map<string, number>
): KanjiEntry[] {
  let list = [...source];

  if (searchQuery.trim()) {
    const qRaw = searchQuery.trim().toLowerCase();
    const qNorm = normalizeJapaneseSearch(searchQuery);
    list = list.filter((item) => {
      if (item.kanji.includes(qRaw)) return true;
      if (item.meanings.some((m) => m.toLowerCase().includes(qRaw))) return true;
      if (item.onyomi.some((o) => normalizeJapaneseSearch(o).includes(qNorm))) return true;
      if (item.kunyomi.some((k) => normalizeJapaneseSearch(k).includes(qNorm))) return true;
      return false;
    });
  }

  return list.sort((a, b) => {
    if (sortMode === 'resemblance' && resemblanceRankMap.size > 0) {
      const rankA = resemblanceRankMap.get(a.kanji) ?? 99999;
      const rankB = resemblanceRankMap.get(b.kanji) ?? 99999;
      if (rankA !== rankB) return rankA - rankB;
      return b.frequency - a.frequency;
    } else if (sortMode === 'frequency') {
      if (scope === 'jisho') {
        const fA = a.jishoFreq ?? 999999;
        const fB = b.jishoFreq ?? 999999;
        if (fA !== fB) return fA - fB;
        return (a.strokeCount ?? 99) - (b.strokeCount ?? 99);
      }
      return b.frequency - a.frequency;
    } else if (sortMode === 'recent') {
      if (scope === 'jisho') {
        return (a.strokeCount ?? 99) - (b.strokeCount ?? 99);
      }
      return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
    } else if (sortMode === 'jlpt_or_length') {
      const jlptA = a.jlpt ?? 99;
      const jlptB = b.jlpt ?? 99;
      if (jlptA !== jlptB) return jlptA - jlptB;
      return (a.jishoFreq ?? 999999) - (b.jishoFreq ?? 999999);
    }
    return 0;
  });
}

interface CatalogKanjiPanelProps {
  scope: KanjiScopeMode;
  isPanelActive: boolean;
  entries: KanjiEntry[];
  scrollKey: string;
  searchQuery: string;
  sortMode: SortMode;
  resemblanceRankMap: Map<string, number>;
  copiedKey: string | null;
  onCopy: (kanji: string, copyId: string) => void;
  onSelectKanji: (entry: KanjiEntry) => void;
  onGoToScan: () => void;
  onClear: () => void;
}

const CatalogKanjiPanel = React.forwardRef<FlatList<KanjiEntry>, CatalogKanjiPanelProps>(
  (
    {
      scope,
      isPanelActive,
      entries,
      scrollKey,
      searchQuery,
      sortMode,
      resemblanceRankMap,
      copiedKey,
      onCopy,
      onSelectKanji,
      onGoToScan,
      onClear,
    },
    ref
  ) => (
    <View
      aria-hidden={!isPanelActive}
      pointerEvents={isPanelActive ? 'auto' : 'none'}
      style={[styles.listPanel, !isPanelActive && styles.listPanelHidden]}
    >
      {entries.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>
            {searchQuery ? 'No matching Kanji.' : 'No Kanji catalogued yet.'}
          </Text>
          {!searchQuery && scope === 'catalog' && (
            <TouchableOpacity style={styles.scanBtn} onPress={onGoToScan}>
              <Text style={styles.scanBtnText}>Go to Scan</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <FlatList
          ref={ref}
          data={entries}
          keyExtractor={(item) => item.kanji}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={7}
          scrollEventThrottle={16}
          onScroll={(e) => setSavedScrollOffset(scrollKey, e.nativeEvent.contentOffset.y)}
          renderItem={({ item }) => {
            const rank = resemblanceRankMap.get(item.kanji);
            const resemblanceRank =
              sortMode === 'resemblance' && rank !== undefined ? rank + 1 : undefined;
            const copyId = `${scope}:${item.kanji}`;
            return (
              <KanjiCard
                entry={item}
                resemblanceRank={resemblanceRank}
                onPress={() => onSelectKanji(item)}
                copied={copiedKey === copyId}
                onCopy={() => onCopy(item.kanji, copyId)}
              />
            );
          }}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          ListFooterComponent={
            scope === 'catalog' ? (
              <TouchableOpacity style={styles.clearBtn} onPress={onClear}>
                <Text style={styles.clearBtnText}>Reset All Data</Text>
              </TouchableOpacity>
            ) : undefined
          }
        />
      )}
    </View>
  )
);
CatalogKanjiPanel.displayName = 'CatalogKanjiPanel';

export const CatalogTab: React.FC<CatalogTabProps> = ({
  isActive = true,
  catalog,
  compoundsCatalog,
  stats,
  onRefresh,
  onGoToScan,
}) => {
  const [viewMode, setViewMode] = useState<CatalogViewMode>('individual');
  const [kanjiScope, setKanjiScope] = useState<KanjiScopeMode>('catalog');
  const [hasOpenedJisho, setHasOpenedJisho] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('frequency');
  const [selectedKanji, setSelectedKanji] = useState<KanjiEntry | null>(null);
  const [resemblanceOrder, setResemblanceOrder] = useState<string[]>([]);
  const [showDrawModal, setShowDrawModal] = useState(false);

  const { copiedKey, copyText } = useCopyFeedback();

  const catalogListRef = useRef<FlatList<KanjiEntry>>(null);
  const jishoListRef = useRef<FlatList<KanjiEntry>>(null);
  const compoundsListRef = useRef<FlatList<CompoundEntry>>(null);

  const catalogKanjiList = useMemo(() => Object.keys(catalog), [catalog]);

  // Pre-merge 13,108 Jisho entries only after the user opens All Jisho at least once
  const mergedJishoList = useMemo(() => {
    if (!hasOpenedJisho) return [];
    const allJisho = getAllJishoKanji();
    return allJisho.map((entry) => {
      const inCat = catalog[entry.kanji];
      return inCat ? { ...entry, ...inCat, jishoFreq: entry.jishoFreq } : entry;
    });
  }, [catalog, hasOpenedJisho]);

  const resemblanceRankMap = useMemo(() => {
    const map = new Map<string, number>();
    resemblanceOrder.forEach((char, idx) => map.set(char, idx));
    return map;
  }, [resemblanceOrder]);

  const inCatalogEntries = useMemo(
    () =>
      filterAndSortKanji(
        Object.values(catalog),
        'catalog',
        searchQuery,
        sortMode,
        resemblanceRankMap
      ),
    [catalog, searchQuery, sortMode, resemblanceRankMap]
  );

  const jishoEntries = useMemo(
    () =>
      hasOpenedJisho
        ? filterAndSortKanji(
            mergedJishoList,
            'jisho',
            searchQuery,
            sortMode,
            resemblanceRankMap
          )
        : [],
    [hasOpenedJisho, mergedJishoList, searchQuery, sortMode, resemblanceRankMap]
  );

  // Filtered & Sorted Compounds
  const compoundEntries = useMemo(() => {
    let list = Object.values(compoundsCatalog);

    if (searchQuery.trim()) {
      const qRaw = searchQuery.trim().toLowerCase();
      const qNorm = normalizeJapaneseSearch(searchQuery);
      list = list.filter((item) => {
        if (item.compound.includes(qRaw)) return true;
        if (item.meaning.toLowerCase().includes(qRaw)) return true;
        if (normalizeJapaneseSearch(item.reading).includes(qNorm)) return true;
        return false;
      });
    }

    const effectiveSort = sortMode === 'resemblance' ? 'frequency' : sortMode;
    return list.sort((a, b) => {
      if (effectiveSort === 'frequency') {
        return b.frequency - a.frequency;
      } else if (effectiveSort === 'recent') {
        return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
      } else if (effectiveSort === 'jlpt_or_length') {
        return b.compound.length - a.compound.length;
      }
      return 0;
    });
  }, [compoundsCatalog, searchQuery, sortMode]);

  useEffect(() => {
    if (!isActive) return;
    if (viewMode === 'compounds') {
      scheduleRestoreOffset(SCROLL_KEY_COMPOUNDS, (offset) => {
        compoundsListRef.current?.scrollToOffset({ offset, animated: false });
      });
    } else if (kanjiScope === 'jisho') {
      scheduleRestoreOffset(SCROLL_KEY_JISHO, (offset) => {
        jishoListRef.current?.scrollToOffset({ offset, animated: false });
      });
    } else {
      scheduleRestoreOffset(SCROLL_KEY_CATALOG, (offset) => {
        catalogListRef.current?.scrollToOffset({ offset, animated: false });
      });
    }
  }, [isActive, viewMode, kanjiScope]);

  const handleSelectScope = (nextScope: KanjiScopeMode) => {
    if (nextScope === 'jisho' && !hasOpenedJisho) {
      setHasOpenedJisho(true);
    }
    setKanjiScope(nextScope);
  };

  const handleClear = () => {
    confirmAction(
      'Clear Catalog',
      'Reset all recorded Kanji, compounds, and history?',
      'Clear All',
      async () => {
        await clearAllData();
        clearSavedScrollOffset('catalog');
        clearSavedScrollOffset('history');
        clearSavedScrollOffset('live');
        setSelectedKanji(null);
        setResemblanceOrder([]);
        setSearchQuery('');
        setSortMode('frequency');
        onRefresh();
      }
    );
  };

  return (
    <View style={styles.container}>
      {/* Minimal Header Stats */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Catalog</Text>
        <Text style={styles.headerStats}>
          {stats.uniqueKanjiCount} unique Kanji • {stats.uniqueCompoundsCount || 0} unique Compounds
        </Text>
      </View>

      {/* Mode Toggle: Individual vs Compounds */}
      <View style={styles.viewModeToggle}>
        <TouchableOpacity
          style={[styles.modeBtn, viewMode === 'individual' && styles.modeBtnActive]}
          onPress={() => setViewMode('individual')}
        >
          <Text style={[styles.modeBtnText, viewMode === 'individual' && styles.modeBtnTextActive]}>
            Individual Kanji ({stats.uniqueKanjiCount})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.modeBtn, viewMode === 'compounds' && styles.modeBtnActive]}
          onPress={() => setViewMode('compounds')}
        >
          <Text style={[styles.modeBtnText, viewMode === 'compounds' && styles.modeBtnTextActive]}>
            Compounds ({stats.uniqueCompoundsCount || 0})
          </Text>
        </TouchableOpacity>
      </View>

      {/* Scope Toggle for Individual Kanji: In Catalog vs All Jisho */}
      {viewMode === 'individual' && (
        <View style={styles.scopeToggleRow}>
          <TouchableOpacity
            style={[styles.scopeBtn, kanjiScope === 'catalog' && styles.scopeBtnActive]}
            onPress={() => handleSelectScope('catalog')}
            activeOpacity={0.7}
          >
            <Text style={[styles.scopeBtnText, kanjiScope === 'catalog' && styles.scopeBtnTextActive]}>
              In Catalog ({stats.uniqueKanjiCount})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.scopeBtn, kanjiScope === 'jisho' && styles.scopeBtnActiveJisho]}
            onPress={() => handleSelectScope('jisho')}
            activeOpacity={0.7}
          >
            <Text style={[styles.scopeBtnText, kanjiScope === 'jisho' && styles.scopeBtnTextActive]}>
              All Jisho (13,108)
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Search Input Row with Draw Search Button */}
      <View style={styles.searchRow}>
        <View style={styles.searchInputWrap}>
          <TextInput
            style={styles.searchInput}
            placeholder={
              viewMode === 'individual'
                ? kanjiScope === 'jisho'
                  ? 'Search all 13,108 Jisho Kanji...'
                  : 'Filter by Kanji, meaning, or reading...'
                : 'Filter compounds, readings, or meanings...'
            }
            placeholderTextColor="#666"
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity
              style={styles.searchClearBtn}
              onPress={() => setSearchQuery('')}
              accessibilityLabel="Clear search"
              activeOpacity={0.7}
            >
              <Text style={styles.searchClearBtnText}>✕</Text>
            </TouchableOpacity>
          )}
        </View>
        {viewMode === 'individual' && (
          <TouchableOpacity
            style={[
              styles.drawBtn,
              resemblanceOrder.length > 0 && styles.drawBtnActive,
            ]}
            onPress={() => setShowDrawModal(true)}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.drawBtnText,
                resemblanceOrder.length > 0 && styles.drawBtnTextActive,
              ]}
            >
              Draw
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Resemblance Active Banner */}
      {resemblanceOrder.length > 0 && viewMode === 'individual' && (
        <View style={styles.resemblanceBar}>
          <View style={styles.resemblanceBarLeft}>
            <Text style={styles.resemblanceBarTitle}>Sorted by Resemblance</Text>
            <Text style={styles.resemblanceBarSub} numberOfLines={1}>
              Drawing matches: {resemblanceOrder.slice(0, 6).join(' ')}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.resemblanceClearBtn}
            onPress={() => {
              setResemblanceOrder([]);
              setSortMode('frequency');
            }}
            activeOpacity={0.7}
          >
            <Text style={styles.resemblanceClearBtnText}>Clear</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Sort Buttons */}
      <View style={styles.sortRow}>
        {resemblanceOrder.length > 0 && viewMode === 'individual' && (
          <TouchableOpacity
            style={[styles.sortBtn, sortMode === 'resemblance' && styles.sortBtnActive]}
            onPress={() => setSortMode('resemblance')}
          >
            <Text
              style={[styles.sortBtnText, sortMode === 'resemblance' && styles.sortBtnTextActive]}
            >
              Resemblance
            </Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[
            styles.sortBtn,
            (sortMode === 'frequency' ||
              (viewMode === 'compounds' && sortMode === 'resemblance')) &&
              styles.sortBtnActive,
          ]}
          onPress={() => setSortMode('frequency')}
        >
          <Text
            style={[
              styles.sortBtnText,
              (sortMode === 'frequency' ||
                (viewMode === 'compounds' && sortMode === 'resemblance')) &&
                styles.sortBtnTextActive,
            ]}
          >
            {viewMode === 'individual' && kanjiScope === 'jisho' ? 'Common' : 'Frequency'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.sortBtn, sortMode === 'recent' && styles.sortBtnActive]}
          onPress={() => setSortMode('recent')}
        >
          <Text style={[styles.sortBtnText, sortMode === 'recent' && styles.sortBtnTextActive]}>
            {viewMode === 'individual' && kanjiScope === 'jisho' ? 'Strokes' : 'Recent'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.sortBtn, sortMode === 'jlpt_or_length' && styles.sortBtnActive]}
          onPress={() => setSortMode('jlpt_or_length')}
        >
          <Text
            style={[styles.sortBtnText, sortMode === 'jlpt_or_length' && styles.sortBtnTextActive]}
          >
            {viewMode === 'individual' ? 'JLPT' : 'Length'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Persistent Layered Lists: Kanji (In Catalog), All Jisho, and Compounds */}
      <View style={styles.listStage}>
        <CatalogKanjiPanel
          ref={catalogListRef}
          scope="catalog"
          isPanelActive={viewMode === 'individual' && kanjiScope === 'catalog'}
          entries={inCatalogEntries}
          scrollKey={SCROLL_KEY_CATALOG}
          searchQuery={searchQuery}
          sortMode={sortMode}
          resemblanceRankMap={resemblanceRankMap}
          copiedKey={copiedKey}
          onCopy={(kanji, copyId) => void copyText(kanji, copyId)}
          onSelectKanji={setSelectedKanji}
          onGoToScan={onGoToScan}
          onClear={handleClear}
        />
        {hasOpenedJisho ? (
          <CatalogKanjiPanel
            ref={jishoListRef}
            scope="jisho"
            isPanelActive={viewMode === 'individual' && kanjiScope === 'jisho'}
            entries={jishoEntries}
            scrollKey={SCROLL_KEY_JISHO}
            searchQuery={searchQuery}
            sortMode={sortMode}
            resemblanceRankMap={resemblanceRankMap}
            copiedKey={copiedKey}
            onCopy={(kanji, copyId) => void copyText(kanji, copyId)}
            onSelectKanji={setSelectedKanji}
            onGoToScan={onGoToScan}
            onClear={handleClear}
          />
        ) : null}

        <View
          aria-hidden={viewMode !== 'compounds'}
          pointerEvents={viewMode === 'compounds' ? 'auto' : 'none'}
          style={[styles.listPanel, viewMode !== 'compounds' && styles.listPanelHidden]}
        >
          {compoundEntries.length === 0 ? (
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyText}>
                {searchQuery ? 'No matching Compounds.' : 'No Compounds catalogued yet.'}
              </Text>
              {!searchQuery && (
                <TouchableOpacity style={styles.scanBtn} onPress={onGoToScan}>
                  <Text style={styles.scanBtnText}>Go to Scan</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <FlatList
              ref={compoundsListRef}
              data={compoundEntries}
              keyExtractor={(item) => item.compound}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              onScroll={(e) =>
                setSavedScrollOffset(SCROLL_KEY_COMPOUNDS, e.nativeEvent.contentOffset.y)
              }
              renderItem={({ item }: { item: CompoundEntry }) => {
                const copyId = `compound:${item.compound}`;
                return (
                  <View style={styles.compoundCard}>
                    <View style={styles.compoundLeft}>
                      <Text style={styles.compoundWord}>{item.compound}</Text>
                      <Text style={styles.compoundReading}>{item.reading}</Text>
                    </View>
                    <View style={styles.compoundCenter}>
                      <Text style={styles.compoundMeaning}>{item.meaning}</Text>
                    </View>
                    <Text style={styles.compoundCount}>{item.frequency}×</Text>
                    <CopyChip
                      copied={copiedKey === copyId}
                      onPress={() => void copyText(item.compound, copyId)}
                    />
                  </View>
                );
              }}
              ListFooterComponent={
                <TouchableOpacity style={styles.clearBtn} onPress={handleClear}>
                  <Text style={styles.clearBtnText}>Reset All Data</Text>
                </TouchableOpacity>
              }
            />
          )}
        </View>
      </View>

      {/* Detail Modal */}
      <KanjiDetailModal
        entry={selectedKanji}
        visible={selectedKanji !== null}
        onClose={() => setSelectedKanji(null)}
      />

      {/* Draw Kanji Search Modal */}
      <DrawKanjiModal
        visible={showDrawModal}
        catalogKanji={catalogKanjiList}
        onSelectMatch={(char) => {
          setSearchQuery(char);
          setResemblanceOrder([char]);
          setSortMode('resemblance');
        }}
        onApplyResemblanceOrder={(candidates) => {
          setResemblanceOrder(candidates);
          setSortMode('resemblance');
          setSearchQuery('');
        }}
        onClose={() => setShowDrawModal(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#111113',
    paddingHorizontal: 16,
  },
  header: {
    paddingVertical: 12,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#FFF',
  },
  headerStats: {
    fontSize: 12,
    color: '#8A8A9A',
    marginTop: 2,
  },
  viewModeToggle: {
    flexDirection: 'row',
    backgroundColor: '#1E1E24',
    borderRadius: 8,
    padding: 3,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#2A2A34',
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 6,
  },
  modeBtnActive: {
    backgroundColor: '#2A2A36',
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#8A8A9A',
  },
  modeBtnTextActive: {
    color: '#FFF',
    fontWeight: 'bold',
  },
  scopeToggleRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 8,
  },
  scopeBtn: {
    flex: 1,
    paddingVertical: 5,
    alignItems: 'center',
    borderRadius: 6,
    backgroundColor: '#18181C',
    borderWidth: 1,
    borderColor: '#26262C',
  },
  scopeBtnActive: {
    backgroundColor: '#28171C',
    borderColor: '#E05666',
  },
  scopeBtnActiveJisho: {
    backgroundColor: '#1A202E',
    borderColor: '#88A0D0',
  },
  scopeBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#8A8A9A',
  },
  scopeBtnTextActive: {
    color: '#FFF',
    fontWeight: '700',
  },
  searchRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  searchInputWrap: {
    flex: 1,
    position: 'relative',
    justifyContent: 'center',
  },
  searchInput: {
    backgroundColor: '#18181C',
    borderRadius: 6,
    paddingLeft: 12,
    paddingRight: 36,
    paddingVertical: 8,
    color: '#FFF',
    fontSize: 16,
    borderWidth: 1,
    borderColor: '#26262C',
  },
  searchClearBtn: {
    position: 'absolute',
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#25252E',
    justifyContent: 'center',
    alignItems: 'center',
  },
  searchClearBtnText: {
    color: '#AAA',
    fontSize: 12,
    fontWeight: '700',
  },
  drawBtn: {
    backgroundColor: '#202028',
    borderRadius: 6,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#30303C',
  },
  drawBtnActive: {
    backgroundColor: '#E05666',
    borderColor: '#E05666',
  },
  drawBtnText: {
    color: '#DDD',
    fontSize: 12,
    fontWeight: '700',
  },
  drawBtnTextActive: {
    color: '#FFF',
  },
  resemblanceBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#26161A',
    borderWidth: 1,
    borderColor: '#E05666',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  resemblanceBarLeft: {
    flex: 1,
    marginRight: 8,
  },
  resemblanceBarTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#FFF',
  },
  resemblanceBarSub: {
    fontSize: 10,
    color: '#E05666',
    marginTop: 1,
  },
  resemblanceClearBtn: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    backgroundColor: '#E05666',
    borderRadius: 4,
  },
  resemblanceClearBtnText: {
    color: '#FFF',
    fontSize: 11,
    fontWeight: 'bold',
  },
  sortRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  sortBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 4,
    backgroundColor: '#1A1A1E',
    borderWidth: 1,
    borderColor: '#26262C',
  },
  sortBtnActive: {
    backgroundColor: '#E05666',
    borderColor: '#E05666',
  },
  sortBtnText: {
    fontSize: 12,
    color: '#8A8A9A',
    fontWeight: '600',
  },
  sortBtnTextActive: {
    color: '#FFF',
  },
  listStage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  listPanel: {
    flex: 1,
    zIndex: 1,
    backgroundColor: '#111113',
  },
  listPanelHidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    zIndex: -1,
    ...(Platform.OS === 'web' ? ({ visibility: 'hidden' } as any) : null),
  },
  listContent: {
    paddingBottom: 20,
  },
  compoundCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#18181C',
    borderRadius: 8,
    padding: 10,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: '#24242A',
  },
  compoundLeft: {
    minWidth: 80,
    marginRight: 10,
  },
  compoundWord: {
    fontSize: 17,
    fontWeight: 'bold',
    color: '#FFF',
  },
  compoundReading: {
    fontSize: 11,
    color: '#E05666',
    marginTop: 2,
  },
  compoundCenter: {
    flex: 1,
  },
  compoundMeaning: {
    fontSize: 13,
    color: '#EEE',
  },
  compoundCount: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#E05666',
    marginLeft: 8,
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 60,
    gap: 12,
  },
  emptyText: {
    fontSize: 14,
    color: '#777',
  },
  scanBtn: {
    backgroundColor: '#26262E',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 6,
  },
  scanBtnText: {
    color: '#E05666',
    fontSize: 13,
    fontWeight: 'bold',
  },
  clearBtn: {
    paddingVertical: 16,
    alignItems: 'center',
  },
  clearBtnText: {
    color: '#E05666',
    fontSize: 12,
  },
});
