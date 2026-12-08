import React, { ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { DialogueBlurb, ExtractedScanData, KanjiEntry, ScannedCompoundItem } from '../types';
import { lookupKanji } from '../services/dictionary';
import { KanjiDetailModal } from './KanjiDetailModal';
import { CopyChip } from './CopyChip';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import {
  getSavedViewMode,
  scheduleRestoreOffset,
  setSavedScrollOffset,
  setSavedViewMode,
} from '../utils/scrollMemory';

interface ScanSummaryModalProps {
  visible: boolean;
  scanData: ExtractedScanData | null;
  onSave?: () => void;
  onCancel: () => void;
  isHistory?: boolean;
  title?: string;
  subtitlePrefix?: string;
  onDelete?: () => void;
  kanjiDetailsMap?: Record<string, KanjiEntry>;
  persistKey?: string;
  isSaving?: boolean;
}

type ViewMode = 'individual' | 'compounds' | 'blurbs' | 'page';
type KanjiSortMode = 'order' | 'frequency' | 'difficulty';
type CompoundSortMode = 'order' | 'frequency' | 'length';

interface ScannedKanjiItem {
  kanji: string;
  countOnPage: number;
  orderIndex: number;
  meanings: string[];
  onyomi: string[];
  kunyomi: string[];
  jlpt: number | null;
  strokeCount: number | null;
  grade: number | null;
  jishoFreq?: number | null;
}

export const ScanSummaryModal: React.FC<ScanSummaryModalProps> = ({
  visible,
  scanData,
  onSave,
  onCancel,
  isHistory = false,
  title,
  subtitlePrefix,
  onDelete,
  kanjiDetailsMap,
  persistKey,
  isSaving = false,
}) => {
  const effectivePersistKey = persistKey || (isHistory ? 'history:active' : 'live:active');
  const viewModeStorageKey = `${effectivePersistKey}:viewmode`;
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    getSavedViewMode<ViewMode>(viewModeStorageKey, 'individual')
  );
  const [kanjiSort, setKanjiSort] = useState<KanjiSortMode>('order');
  const [compoundSort, setCompoundSort] = useState<CompoundSortMode>('order');
  const [detailEntry, setDetailEntry] = useState<KanjiEntry | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [selectedBlurbIdx, setSelectedBlurbIdx] = useState<number | null>(null);

  const { copiedKey, copyText } = useCopyFeedback();

  const modeBarScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const kanjiListRef = useRef<FlatList<ScannedKanjiItem>>(null);
  const compoundListRef = useRef<FlatList<ScannedCompoundItem>>(null);
  const blurbsListRef = useRef<FlatList<DialogueBlurb>>(null);
  const pageScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const effectiveViewMode: ViewMode =
    viewMode === 'page' && !scanData?.imageUri ? 'individual' : viewMode;

  const handleSelectViewMode = (mode: ViewMode) => {
    setSavedViewMode(viewModeStorageKey, mode);
    setViewMode(mode);
  };

  useEffect(() => {
    if (!visible || !scanData) return;
    scheduleRestoreOffset(`${effectivePersistKey}:modebar`, (x) => {
      modeBarScrollRef.current?.scrollTo({ x, animated: false });
    });

    if (effectiveViewMode === 'individual') {
      scheduleRestoreOffset(`${effectivePersistKey}:individual`, (offset) => {
        kanjiListRef.current?.scrollToOffset({ offset, animated: false });
      });
    } else if (effectiveViewMode === 'compounds') {
      scheduleRestoreOffset(`${effectivePersistKey}:compounds`, (offset) => {
        compoundListRef.current?.scrollToOffset({ offset, animated: false });
      });
    } else if (effectiveViewMode === 'blurbs') {
      scheduleRestoreOffset(`${effectivePersistKey}:blurbs`, (offset) => {
        blurbsListRef.current?.scrollToOffset({ offset, animated: false });
      });
    } else if (effectiveViewMode === 'page') {
      scheduleRestoreOffset(`${effectivePersistKey}:page`, (y) => {
        pageScrollRef.current?.scrollTo({ y, animated: false });
      });
    }
  }, [visible, scanData, effectiveViewMode, effectivePersistKey]);

  // 1. Processed Individual Kanji List
  const kanjiItems = useMemo(() => {
    if (!scanData) return [];

    const list: ScannedKanjiItem[] = scanData.individual.unique.map((char, index) => {
      const saved = kanjiDetailsMap?.[char];
      const details = saved || lookupKanji(char);
      return {
        kanji: char,
        countOnPage: scanData.individual.counts[char] || 1,
        orderIndex: index,
        meanings: details.meanings,
        onyomi: details.onyomi,
        kunyomi: details.kunyomi,
        jlpt: details.jlpt,
        strokeCount: details.strokeCount,
        grade: details.grade,
        jishoFreq: details.jishoFreq ?? null,
      };
    });

    return list.sort((a, b) => {
      if (kanjiSort === 'order') {
        return a.orderIndex - b.orderIndex;
      } else if (kanjiSort === 'frequency') {
        if (b.countOnPage !== a.countOnPage) return b.countOnPage - a.countOnPage;
        return a.orderIndex - b.orderIndex;
      } else if (kanjiSort === 'difficulty') {
        const rankA = a.jlpt !== null ? a.jlpt : 0;
        const rankB = b.jlpt !== null ? b.jlpt : 0;
        if (rankA !== rankB) return rankA - rankB;
        return (b.strokeCount || 0) - (a.strokeCount || 0);
      }
      return 0;
    });
  }, [scanData, kanjiSort, kanjiDetailsMap]);

  // 2. Processed Compounds List
  const compoundItems = useMemo(() => {
    if (!scanData) return [];

    const list: ScannedCompoundItem[] = [...scanData.compounds];

    return list.sort((a, b) => {
      if (compoundSort === 'order') {
        return a.orderIndex - b.orderIndex;
      } else if (compoundSort === 'frequency') {
        if (b.countOnPage !== a.countOnPage) return b.countOnPage - a.countOnPage;
        return a.orderIndex - b.orderIndex;
      } else if (compoundSort === 'length') {
        if (b.compound.length !== a.compound.length) {
          return b.compound.length - a.compound.length;
        }
        return a.orderIndex - b.orderIndex;
      }
      return 0;
    });
  }, [scanData, compoundSort]);

  if (!scanData) return null;

  const handleOpenDetail = (item: ScannedKanjiItem) => {
    const saved = kanjiDetailsMap?.[item.kanji];
    setDetailEntry({
      kanji: item.kanji,
      frequency: saved ? saved.frequency : item.countOnPage,
      meanings: item.meanings,
      onyomi: item.onyomi,
      kunyomi: item.kunyomi,
      jlpt: item.jlpt,
      strokeCount: item.strokeCount,
      grade: item.grade,
      jishoFreq: item.jishoFreq ?? null,
      firstSeen: saved?.firstSeen || new Date().toISOString(),
      lastSeen: saved?.lastSeen || new Date().toISOString(),
    });
  };

  const renderBlurbCard = (blurb: DialogueBlurb, idx: number, showDismiss: boolean = false) => {
    const copyId = `blurb:${idx}`;
    return (
      <View style={[styles.blurbCard, showDismiss && { marginBottom: 8 }]}>
        <View style={styles.blurbHeader}>
          <Text style={styles.blurbIndexBadge}>
            {showDismiss ? `Selected Bubble #${idx + 1}` : `Bubble #${idx + 1}`}
          </Text>
          <View style={styles.blurbHeaderActions}>
            {blurb.japanese ? (
              <CopyChip
                copied={copiedKey === copyId}
                onPress={() => void copyText(blurb.japanese, copyId)}
              />
            ) : null}
            {showDismiss ? (
              <TouchableOpacity onPress={() => setSelectedBlurbIdx(null)} activeOpacity={0.7}>
                <Text style={styles.dismissBubbleText}>Dismiss</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
        <Text style={styles.blurbJapanese}>{blurb.japanese}</Text>
        {blurb.reading ? <Text style={styles.blurbReading}>{blurb.reading}</Text> : null}
        <Text style={styles.blurbTranslation}>{blurb.translation}</Text>
        {blurb.notes ? (
          <View style={styles.blurbNotesBox}>
            <Text style={styles.blurbNotesLabel}>JAPANESE NUANCE & CONTEXT</Text>
            <Text style={styles.blurbNotesText}>{blurb.notes}</Text>
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onCancel}
    >
      <View style={styles.modalRoot}>
        {/* Backdrop overlay: only dismisses on tap when viewing saved History */}
        <TouchableWithoutFeedback onPress={isHistory ? onCancel : undefined}>
          <View style={styles.backdropOverlay} />
        </TouchableWithoutFeedback>

        {/* Foreground Sheet (Not wrapped in Pressable so FlatList receives all scroll events) */}
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <Text style={styles.title}>{title || (isHistory ? 'Scan Details' : 'Scanned Page')}</Text>
            <Text style={styles.subtitle}>
              {subtitlePrefix ? `${subtitlePrefix} • ` : ''}
              {scanData.individual.all.length} Kanji ({scanData.individual.unique.length} unique) •{' '}
              {scanData.compounds.length} Compounds
              {scanData.blurbs && scanData.blurbs.length > 0
                ? ` • ${scanData.blurbs.length} Blurbs`
                : ''}
            </Text>
          </View>

          {/* Mode Toggle: Dynamically sized tabs that fit neatly without wrapping */}
          <View style={styles.viewModeToggle}>
            <ScrollView
              ref={modeBarScrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.viewModeToggleContent}
              scrollEventThrottle={16}
              onScroll={(e) =>
                setSavedScrollOffset(`${effectivePersistKey}:modebar`, e.nativeEvent.contentOffset.x)
              }
            >
              <TouchableOpacity
                style={[styles.modeBtn, effectiveViewMode === 'individual' && styles.modeBtnActive]}
                onPress={() => handleSelectViewMode('individual')}
                activeOpacity={0.7}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.modeBtnText,
                    effectiveViewMode === 'individual' && styles.modeBtnTextActive,
                  ]}
                >
                  Kanji ({scanData.individual.unique.length})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modeBtn, effectiveViewMode === 'compounds' && styles.modeBtnActive]}
                onPress={() => handleSelectViewMode('compounds')}
                activeOpacity={0.7}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.modeBtnText,
                    effectiveViewMode === 'compounds' && styles.modeBtnTextActive,
                  ]}
                >
                  Compounds ({scanData.compounds.length})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modeBtn, effectiveViewMode === 'blurbs' && styles.modeBtnActive]}
                onPress={() => handleSelectViewMode('blurbs')}
                activeOpacity={0.7}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.modeBtnText,
                    effectiveViewMode === 'blurbs' && styles.modeBtnTextActive,
                  ]}
                >
                  Translation ({scanData.blurbs ? scanData.blurbs.length : 0})
                </Text>
              </TouchableOpacity>

              {scanData.imageUri ? (
                <TouchableOpacity
                  style={[styles.modeBtn, effectiveViewMode === 'page' && styles.modeBtnActive]}
                  onPress={() => handleSelectViewMode('page')}
                  activeOpacity={0.7}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.modeBtnText,
                      effectiveViewMode === 'page' && styles.modeBtnTextActive,
                    ]}
                  >
                    Page
                  </Text>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
          </View>

          {/* Sort & Order Controls */}
          {effectiveViewMode === 'individual' ? (
            <View style={styles.sortBar}>
              <TouchableOpacity
                style={[styles.sortBtn, kanjiSort === 'order' && styles.sortBtnActive]}
                onPress={() => setKanjiSort('order')}
              >
                <Text style={[styles.sortBtnText, kanjiSort === 'order' && styles.sortBtnTextActive]}>
                  Order (R→L)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sortBtn, kanjiSort === 'frequency' && styles.sortBtnActive]}
                onPress={() => setKanjiSort('frequency')}
              >
                <Text
                  style={[styles.sortBtnText, kanjiSort === 'frequency' && styles.sortBtnTextActive]}
                >
                  Frequency
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sortBtn, kanjiSort === 'difficulty' && styles.sortBtnActive]}
                onPress={() => setKanjiSort('difficulty')}
              >
                <Text
                  style={[styles.sortBtnText, kanjiSort === 'difficulty' && styles.sortBtnTextActive]}
                >
                  Difficulty
                </Text>
              </TouchableOpacity>
            </View>
          ) : effectiveViewMode === 'compounds' ? (
            <View style={styles.sortBar}>
              <TouchableOpacity
                style={[styles.sortBtn, compoundSort === 'order' && styles.sortBtnActive]}
                onPress={() => setCompoundSort('order')}
              >
                <Text
                  style={[styles.sortBtnText, compoundSort === 'order' && styles.sortBtnTextActive]}
                >
                  Order (R→L)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sortBtn, compoundSort === 'frequency' && styles.sortBtnActive]}
                onPress={() => setCompoundSort('frequency')}
              >
                <Text
                  style={[
                    styles.sortBtnText,
                    compoundSort === 'frequency' && styles.sortBtnTextActive,
                  ]}
                >
                  Frequency
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sortBtn, compoundSort === 'length' && styles.sortBtnActive]}
                onPress={() => setCompoundSort('length')}
              >
                <Text
                  style={[styles.sortBtnText, compoundSort === 'length' && styles.sortBtnTextActive]}
                >
                  Length
                </Text>
              </TouchableOpacity>
            </View>
          ) : effectiveViewMode === 'blurbs' ? (
            <View style={styles.blurbHintBar}>
              <Text style={styles.blurbHintText}>Reading Order: Right → Left, Top → Bottom</Text>
            </View>
          ) : (
            <View style={styles.overlayControlRow}>
              <Text style={styles.blurbHintText}>Tap any bubble to inspect full notes</Text>
              <TouchableOpacity
                style={[styles.overlayToggleBtn, showOverlay && styles.overlayToggleBtnActive]}
                onPress={() => setShowOverlay((prev) => !prev)}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.overlayToggleText,
                    showOverlay && styles.overlayToggleTextActive,
                  ]}
                >
                  {showOverlay ? 'Overlay: ON' : 'Original'}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Persistent Layered Scrollable Views */}
          <View style={styles.listStage}>
            <View
              aria-hidden={effectiveViewMode !== 'individual'}
              pointerEvents={effectiveViewMode === 'individual' ? 'auto' : 'none'}
              style={[
                styles.listPanel,
                effectiveViewMode !== 'individual' && styles.listPanelHidden,
              ]}
            >
              <FlatList
                ref={kanjiListRef}
                style={styles.scrollList}
                data={kanjiItems}
                keyExtractor={(item) => item.kanji}
                showsVerticalScrollIndicator={true}
                contentContainerStyle={styles.listContent}
                scrollEventThrottle={16}
                onScroll={(e) =>
                  setSavedScrollOffset(
                    `${effectivePersistKey}:individual`,
                    e.nativeEvent.contentOffset.y
                  )
                }
                ListEmptyComponent={
                  <View style={styles.emptyBlurbs}>
                    <Text style={styles.emptyBlurbsText}>
                      No individual Kanji detected on this page.
                    </Text>
                  </View>
                }
                renderItem={({ item }) => {
                  const meaningPreview = item.meanings.slice(0, 2).join(', ');
                  const readingsPreview = [
                    ...(item.onyomi.slice(0, 1) || []),
                    ...(item.kunyomi.slice(0, 1) || []),
                  ].join(' / ');
                  const copyId = `kanji:${item.kanji}`;

                  return (
                    <TouchableOpacity
                      style={styles.row}
                      onPress={() => handleOpenDetail(item)}
                      onLongPress={() => void copyText(item.kanji, copyId)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.kanjiChar}>{item.kanji}</Text>
                      <View style={styles.infoCol}>
                        <Text style={styles.meaningText} numberOfLines={1}>
                          {meaningPreview || 'No definition'}
                        </Text>
                        <Text style={styles.readingText} numberOfLines={1}>
                          {readingsPreview || '—'}
                        </Text>
                      </View>
                      <View style={styles.metaCol}>
                        <Text style={styles.countText}>{item.countOnPage}×</Text>
                        {item.jlpt !== null ? (
                          <Text style={styles.tagText}>N{item.jlpt}</Text>
                        ) : item.strokeCount !== null ? (
                          <Text style={styles.tagText}>{item.strokeCount}s</Text>
                        ) : null}
                      </View>
                      <CopyChip
                        copied={copiedKey === copyId}
                        onPress={() => void copyText(item.kanji, copyId)}
                      />
                    </TouchableOpacity>
                  );
                }}
              />
            </View>

            <View
              aria-hidden={effectiveViewMode !== 'compounds'}
              pointerEvents={effectiveViewMode === 'compounds' ? 'auto' : 'none'}
              style={[
                styles.listPanel,
                effectiveViewMode !== 'compounds' && styles.listPanelHidden,
              ]}
            >
              <FlatList
                ref={compoundListRef}
                style={styles.scrollList}
                data={compoundItems}
                keyExtractor={(item) => item.compound}
                showsVerticalScrollIndicator={true}
                contentContainerStyle={styles.listContent}
                scrollEventThrottle={16}
                onScroll={(e) =>
                  setSavedScrollOffset(
                    `${effectivePersistKey}:compounds`,
                    e.nativeEvent.contentOffset.y
                  )
                }
                ListEmptyComponent={
                  <View style={styles.emptyBlurbs}>
                    <Text style={styles.emptyBlurbsText}>
                      No compound words detected on this page.
                    </Text>
                  </View>
                }
                renderItem={({ item }) => {
                  const copyId = `compound:${item.compound}`;
                  return (
                    <View style={styles.row}>
                      <View style={styles.compoundLeft}>
                        <Text style={styles.compoundWord}>{item.compound}</Text>
                        <Text style={styles.compoundReading}>{item.reading}</Text>
                      </View>
                      <View style={styles.compoundCenter}>
                        <Text style={styles.meaningText}>{item.meaning}</Text>
                      </View>
                      <View style={styles.metaCol}>
                        <Text style={styles.countText}>{item.countOnPage}×</Text>
                      </View>
                      <CopyChip
                        copied={copiedKey === copyId}
                        onPress={() => void copyText(item.compound, copyId)}
                      />
                    </View>
                  );
                }}
              />
            </View>

            <View
              aria-hidden={effectiveViewMode !== 'blurbs'}
              pointerEvents={effectiveViewMode === 'blurbs' ? 'auto' : 'none'}
              style={[
                styles.listPanel,
                effectiveViewMode !== 'blurbs' && styles.listPanelHidden,
              ]}
            >
              <FlatList
                ref={blurbsListRef}
                style={styles.scrollList}
                data={scanData.blurbs || []}
                keyExtractor={(item, index) => `blurb-${item.orderIndex ?? index}`}
                showsVerticalScrollIndicator={true}
                contentContainerStyle={styles.listContent}
                scrollEventThrottle={16}
                onScroll={(e) =>
                  setSavedScrollOffset(
                    `${effectivePersistKey}:blurbs`,
                    e.nativeEvent.contentOffset.y
                  )
                }
                ListEmptyComponent={
                  <View style={styles.emptyBlurbs}>
                    <Text style={styles.emptyBlurbsText}>
                      No speech bubbles or dialogue detected on this page.
                    </Text>
                  </View>
                }
                renderItem={({ item, index }) => renderBlurbCard(item, index)}
              />
            </View>

            <View
              aria-hidden={effectiveViewMode !== 'page'}
              pointerEvents={effectiveViewMode === 'page' ? 'auto' : 'none'}
              style={[
                styles.listPanel,
                effectiveViewMode !== 'page' && styles.listPanelHidden,
              ]}
            >
              {selectedBlurbIdx !== null && scanData.blurbs?.[selectedBlurbIdx]
                ? renderBlurbCard(scanData.blurbs[selectedBlurbIdx], selectedBlurbIdx, true)
                : null}

              <ScrollView
                ref={pageScrollRef}
                style={styles.scrollList}
                contentContainerStyle={styles.listContent}
                showsVerticalScrollIndicator={true}
                scrollEventThrottle={16}
                onScroll={(e) =>
                  setSavedScrollOffset(
                    `${effectivePersistKey}:page`,
                    e.nativeEvent.contentOffset.y
                  )
                }
              >
                {scanData.imageUri ? (
                  <View
                    style={[
                      styles.pageCanvas,
                      { aspectRatio: scanData.imageAspectRatio || 0.7 },
                    ]}
                  >
                    <Image
                      source={{ uri: scanData.imageUri }}
                      style={styles.pageImage}
                      resizeMode="contain"
                    />

                    {showOverlay ? <View style={styles.pageDimScrim} pointerEvents="none" /> : null}

                    {showOverlay &&
                      (scanData.blurbs || []).map((blurb, idx) => {
                        if (!blurb.box) return null;
                        const [ymin, xmin, ymax, xmax] = blurb.box;
                        const leftPct = Math.max(1, Math.min(74, xmin / 10));
                        const topPct = Math.max(1, Math.min(88, ymin / 10));
                        const widthPct = Math.max(24, Math.min(98 - leftPct, (xmax - xmin) / 10));
                        const minHeightPct = Math.max(8, Math.min(98 - topPct, (ymax - ymin) / 10));
                        const isSelected = selectedBlurbIdx === idx;

                        return (
                          <TouchableOpacity
                            key={`overlay-${blurb.orderIndex ?? idx}`}
                            style={[
                              styles.overlayBubble,
                              {
                                top: `${topPct}%`,
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                minHeight: `${minHeightPct}%`,
                                zIndex: isSelected ? 20 : 1,
                              },
                              isSelected && styles.overlayBubbleSelected,
                            ]}
                            onPress={() =>
                              setSelectedBlurbIdx((prev) => (prev === idx ? null : idx))
                            }
                            activeOpacity={0.85}
                          >
                            <Text style={styles.overlayBubbleNum}>#{idx + 1}</Text>
                            <Text style={styles.overlayBubbleText} numberOfLines={5}>
                              {blurb.translation}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                  </View>
                ) : (
                  <View style={styles.emptyBlurbs}>
                    <Text style={styles.emptyBlurbsText}>
                      Original image not available for this scan.
                    </Text>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>

          {/* Action Footer */}
          {isHistory ? (
            <View style={styles.footer}>
              {onDelete ? (
                <TouchableOpacity style={styles.discardBtn} onPress={onDelete} activeOpacity={0.7}>
                  <Text style={styles.discardBtnText}>Delete Scan</Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                style={[styles.saveBtn, { backgroundColor: '#33333E' }]}
                onPress={onCancel}
                activeOpacity={0.8}
              >
                <Text style={styles.saveBtnText}>Close</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.footer}>
              <TouchableOpacity
                style={[styles.discardBtn, isSaving && styles.btnDisabled]}
                onPress={onCancel}
                disabled={isSaving}
                activeOpacity={0.7}
              >
                <Text style={styles.discardBtnText}>Discard</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.saveBtn, isSaving && styles.btnDisabled]}
                onPress={() => onSave?.()}
                disabled={isSaving}
                activeOpacity={0.8}
              >
                <Text style={styles.saveBtnText}>
                  {isSaving ? 'Saving...' : 'Save to Catalog & History'}
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>

      <KanjiDetailModal
        entry={detailEntry}
        visible={detailEntry !== null}
        onClose={() => setDetailEntry(null)}
      />
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'transparent',
  },
  backdropOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  sheet: {
    backgroundColor: '#16161A',
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    height: '86%',
    paddingTop: 16,
    paddingHorizontal: 16,
    paddingBottom: 24,
    borderTopWidth: 1,
    borderColor: '#26262E',
  },
  header: {
    marginBottom: 10,
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#FFF',
  },
  subtitle: {
    fontSize: 12,
    color: '#8A8A9A',
    marginTop: 2,
  },
  viewModeToggle: {
    backgroundColor: '#1E1E24',
    borderRadius: 8,
    padding: 3,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#2A2A34',
    flexGrow: 0,
    flexShrink: 0,
  },
  viewModeToggleContent: {
    flexDirection: 'row',
    flexGrow: 1,
    minWidth: '100%',
    gap: 3,
  },
  modeBtn: {
    flexGrow: 1,
    flexShrink: 0,
    paddingVertical: 7,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
  },
  modeBtnActive: {
    backgroundColor: '#2A2A36',
  },
  modeBtnText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#8A8A9A',
  },
  modeBtnTextActive: {
    color: '#FFF',
    fontWeight: 'bold',
  },
  sortBar: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  sortBtn: {
    flex: 1,
    paddingVertical: 6,
    alignItems: 'center',
    borderRadius: 6,
    backgroundColor: '#202026',
    borderWidth: 1,
    borderColor: '#2C2C36',
  },
  sortBtnActive: {
    backgroundColor: '#E05666',
    borderColor: '#E05666',
  },
  sortBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#8A8A9A',
  },
  sortBtnTextActive: {
    color: '#FFF',
  },
  blurbHintBar: {
    backgroundColor: '#1B1B22',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#282834',
    alignItems: 'center',
  },
  blurbHintText: {
    fontSize: 11,
    color: '#8A8A9A',
    fontWeight: '600',
  },
  blurbCard: {
    backgroundColor: '#1E1E24',
    padding: 12,
    borderRadius: 8,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#26262E',
    gap: 8,
  },
  blurbHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  blurbHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  blurbIndexBadge: {
    fontSize: 10,
    fontWeight: '700',
    color: '#8A8A9A',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  blurbJapanese: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFF',
    lineHeight: 22,
  },
  blurbReading: {
    fontSize: 13,
    color: '#EB8F9B',
    lineHeight: 19,
    marginTop: -2,
  },
  blurbTranslation: {
    fontSize: 14,
    color: '#EEE',
    lineHeight: 20,
  },
  blurbNotesBox: {
    backgroundColor: '#16161A',
    borderRadius: 6,
    padding: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#E05666',
    marginTop: 2,
    gap: 4,
  },
  blurbNotesLabel: {
    fontSize: 9,
    fontWeight: '800',
    color: '#E05666',
    letterSpacing: 0.8,
  },
  blurbNotesText: {
    fontSize: 12,
    color: '#A5A5B8',
    lineHeight: 18,
  },
  emptyBlurbs: {
    paddingVertical: 36,
    alignItems: 'center',
  },
  emptyBlurbsText: {
    color: '#777',
    fontSize: 13,
  },
  scrollList: {
    flex: 1,
  },
  listStage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  listPanel: {
    flex: 1,
    zIndex: 1,
    backgroundColor: '#16161A',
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
    paddingBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E1E24',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: '#26262E',
  },
  kanjiChar: {
    fontSize: 26,
    fontWeight: 'bold',
    color: '#FFF',
    width: 36,
    textAlign: 'center',
    marginRight: 10,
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
    justifyContent: 'center',
  },
  infoCol: {
    flex: 1,
    justifyContent: 'center',
  },
  meaningText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#EEE',
  },
  readingText: {
    fontSize: 11,
    color: '#8A8A9A',
    marginTop: 2,
  },
  metaCol: {
    alignItems: 'flex-end',
    marginLeft: 8,
  },
  countText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#E05666',
  },
  tagText: {
    fontSize: 10,
    color: '#88A0D0',
    fontWeight: '600',
    marginTop: 2,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#202026',
  },
  discardBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 6,
    backgroundColor: '#26262E',
    alignItems: 'center',
  },
  discardBtnText: {
    color: '#AAA',
    fontSize: 13,
    fontWeight: '600',
  },
  saveBtn: {
    flex: 2,
    paddingVertical: 12,
    borderRadius: 6,
    backgroundColor: '#E05666',
    alignItems: 'center',
  },
  btnDisabled: {
    opacity: 0.5,
  },
  saveBtnText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: 'bold',
  },
  overlayControlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  overlayToggleBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: '#1E1E24',
    borderWidth: 1,
    borderColor: '#2A2A34',
  },
  overlayToggleBtnActive: {
    backgroundColor: '#28171C',
    borderColor: '#E05666',
  },
  overlayToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#8A8A9A',
  },
  overlayToggleTextActive: {
    color: '#E05666',
  },
  pageCanvas: {
    width: '100%',
    position: 'relative',
    backgroundColor: '#0E0E12',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#26262E',
  },
  pageImage: {
    width: '100%',
    height: '100%',
  },
  pageDimScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(10, 10, 14, 0.48)',
  },
  overlayBubble: {
    position: 'absolute',
    backgroundColor: 'rgba(18, 18, 24, 0.9)',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#3A3A4A',
    padding: 4,
    justifyContent: 'center',
  },
  overlayBubbleSelected: {
    borderColor: '#E05666',
    borderWidth: 1.5,
    backgroundColor: 'rgba(30, 18, 24, 0.96)',
  },
  overlayBubbleNum: {
    fontSize: 9,
    fontWeight: '800',
    color: '#E05666',
    marginBottom: 1,
  },
  overlayBubbleText: {
    fontSize: 10,
    lineHeight: 13,
    color: '#FFF',
    fontWeight: '500',
  },
  dismissBubbleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#E05666',
  },
});
