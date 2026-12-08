import React, { ComponentRef, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { ScanSummaryModal } from './ScanSummaryModal';
import { recordScanData, loadScanMode, saveScanMode } from '../services/storage';
import { scanMangaImage, scanMangaText } from '../services/visionScanner';
import { ExtractedScanData, ScanMode } from '../types';
import { showAlert, confirmAction } from '../utils/alerts';
import {
  clearSavedScrollOffset,
  scheduleRestoreOffset,
  setSavedScrollOffset,
} from '../utils/scrollMemory';

const SCAN_SCROLL_KEY = 'scan:main';

const FAST_IMAGE_DIM = 1280;
const FAST_IMAGE_QUALITY = 0.82;
const ACCURATE_IMAGE_DIM = 2048;
const ACCURATE_IMAGE_QUALITY = 0.9;
const DISPLAY_IMAGE_DIM = 1024;
const DISPLAY_IMAGE_QUALITY = 0.72;

interface PreparedPhoto {
  /** Normalized 0° image URI (file:// on native or data URL on web) for lossless re-rotation */
  baseUri: string;
  uri: string;
  base64: string;
  aspectRatio: number;
  rotationDeg: number;
}

/**
 * Single-pass HTML5 canvas resize + rotate on Web (avoids double PNG->JPEG re-encoding
 * and handles blob:/data: URIs reliably across Safari iOS PWA and Chrome).
 */
async function prepareImageOnWeb(
  uri: string,
  rotateDeg: number,
  maxDim: number,
  quality: number
): Promise<{ uri: string; base64: string; aspectRatio: number }> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('Browser canvas unavailable.');
  }

  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => {
      try {
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          reject(new Error('Image has empty dimensions.'));
          return;
        }

        const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
        const drawW = Math.max(1, Math.round(srcW * scale));
        const drawH = Math.max(1, Math.round(srcH * scale));

        const normalizedDeg = ((rotateDeg % 360) + 360) % 360;
        const swapsAxes = normalizedDeg === 90 || normalizedDeg === 270;
        const outW = swapsAxes ? drawH : drawW;
        const outH = swapsAxes ? drawW : drawH;

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not initialize image canvas.'));
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.translate(outW / 2, outH / 2);
        if (normalizedDeg !== 0) {
          ctx.rotate((normalizedDeg * Math.PI) / 180);
        }
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.width = 0;
        canvas.height = 0;

        const base64 = (dataUrl.split(',')[1] || '').trim();
        if (!base64) {
          reject(new Error('Failed to encode JPEG image.'));
          return;
        }
        resolve({
          uri: dataUrl,
          base64,
          aspectRatio: outW / outH,
        });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('Could not load selected image.'));
    img.src = uri;
  });
}

/**
 * Normalizes EXIF orientation directly onto JPEG bitmap pixels, applies `rotateDeg`,
 * and downscales to `maxDim` across Web, iOS, and Android.
 */
async function prepareImageForScan(
  sourceUri: string,
  rotateDeg: number = 0,
  existingBaseUri?: string,
  maxDim: number = ACCURATE_IMAGE_DIM,
  quality: number = ACCURATE_IMAGE_QUALITY
): Promise<PreparedPhoto> {
  const normalizedDeg = ((rotateDeg % 360) + 360) % 360;
  const inputUri = existingBaseUri || sourceUri;

  if (Platform.OS === 'web') {
    try {
      const encoded = await prepareImageOnWeb(inputUri, normalizedDeg, maxDim, quality);
      return {
        baseUri: existingBaseUri || encoded.uri,
        uri: encoded.uri,
        base64: encoded.base64,
        aspectRatio: encoded.aspectRatio,
        rotationDeg: normalizedDeg,
      };
    } catch {
      // Fall back to expo-image-manipulator below if direct canvas fails
    }
  }

  const ctx = ImageManipulator.manipulate(inputUri, {
    maxWidth: maxDim,
    maxHeight: maxDim,
  });
  let imageRef: Awaited<ReturnType<typeof ctx.renderAsync>> | null = null;
  try {
    if (normalizedDeg !== 0) {
      ctx.rotate(normalizedDeg);
    }
    imageRef = await ctx.renderAsync();
    const result = await imageRef.saveAsync({
      compress: quality,
      format: SaveFormat.JPEG,
      base64: true,
    });
    const cleanBase64 = (result.base64 || '').replace(/^data:[^;]+;base64,/, '');
    const dataUri = `data:image/jpeg;base64,${cleanBase64}`;
    const aspectRatio =
      result.width > 0 && result.height > 0 ? result.width / result.height : 0.7;
    return {
      baseUri: existingBaseUri || (result.uri && Platform.OS !== 'web' ? result.uri : dataUri),
      uri: dataUri,
      base64: cleanBase64,
      aspectRatio,
      rotationDeg: normalizedDeg,
    };
  } finally {
    try {
      ctx.release?.();
    } catch {
      // Safe cleanup guard
    }
    try {
      imageRef?.release?.();
    } catch {
      // Safe cleanup guard
    }
  }
}

interface ScanModeToggleProps {
  mode: ScanMode;
  onChange: (mode: ScanMode) => void;
  disabled?: boolean;
  compact?: boolean;
}

const ScanModeToggle: React.FC<ScanModeToggleProps> = ({
  mode,
  onChange,
  disabled = false,
  compact = false,
}) => (
  <View style={[styles.modeRow, compact && styles.modeRowCompact]}>
    <View style={styles.modeLabelWrap}>
      <Text style={styles.modeLabel}>Scan Precision</Text>
      <Text style={styles.modeDesc}>
        {mode === 'fast'
          ? 'Quick results · lower latency'
          : 'Ultra-high detail · max accuracy'}
      </Text>
    </View>
    <View style={styles.modeSwitch}>
      <TouchableOpacity
        style={[
          styles.modeOption,
          mode === 'fast' && styles.modeOptionActive,
          disabled && styles.btnDisabled,
        ]}
        onPress={() => onChange('fast')}
        disabled={disabled}
        activeOpacity={0.75}
      >
        <Text
          style={[
            styles.modeOptionText,
            mode === 'fast' && styles.modeOptionTextActive,
          ]}
        >
          Fast
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[
          styles.modeOption,
          mode === 'accurate' && styles.modeOptionActive,
          disabled && styles.btnDisabled,
        ]}
        onPress={() => onChange('accurate')}
        disabled={disabled}
        activeOpacity={0.75}
      >
        <Text
          style={[
            styles.modeOptionText,
            mode === 'accurate' && styles.modeOptionTextActive,
          ]}
        >
          Accurate
        </Text>
      </TouchableOpacity>
    </View>
  </View>
);

interface ScanTabProps {
  isActive?: boolean;
  onScanRecorded: () => void;
  isScanning: boolean;
  setIsScanning: (val: boolean) => void;
  scanData: ExtractedScanData | null;
  setScanData: (data: ExtractedScanData | null) => void;
  showSummary: boolean;
  setShowSummary: (val: boolean) => void;
}

export const ScanTab: React.FC<ScanTabProps> = ({
  isActive = true,
  onScanRecorded,
  isScanning,
  setIsScanning,
  scanData,
  setScanData,
  showSummary,
  setShowSummary,
}) => {
  const [directText, setDirectText] = useState('');
  const [scanMode, setScanMode] = useState<ScanMode>('accurate');
  const [pendingPhoto, setPendingPhoto] = useState<PreparedPhoto | null>(null);
  const [failedPhoto, setFailedPhoto] = useState<PreparedPhoto | null>(null);
  const [isAdjustingPhoto, setIsAdjustingPhoto] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [liveScanKey, setLiveScanKey] = useState('live-0');
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const liveScanSeqRef = useRef(0);
  const isSavingRef = useRef(false);

  useEffect(() => {
    let active = true;
    loadScanMode()
      .then((stored) => {
        if (active) setScanMode(stored);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (isActive) {
      scheduleRestoreOffset(SCAN_SCROLL_KEY, (y) => {
        scrollRef.current?.scrollTo({ y, animated: false });
      });
    }
  }, [isActive]);

  const handleChangeScanMode = (nextMode: ScanMode) => {
    setScanMode(nextMode);
    void saveScanMode(nextMode);
  };

  const handleExtracted = (data: ExtractedScanData) => {
    if (
      data.individual.all.length === 0 &&
      data.compounds.length === 0 &&
      (!data.blurbs || data.blurbs.length === 0)
    ) {
      showAlert('No Content Found', 'No Kanji, compounds, or dialogue detected on this page.');
      return;
    }
    liveScanSeqRef.current += 1;
    const nextKey = `live-${liveScanSeqRef.current}`;
    clearSavedScrollOffset(nextKey);
    setLiveScanKey(nextKey);
    setFailedPhoto(null);
    setScanData(data);
    setShowSummary(true);
  };

  const handlePhotoPicked = async (assetUri: string) => {
    setIsAdjustingPhoto(true);
    setFailedPhoto(null);
    try {
      const prepared = await prepareImageForScan(assetUri, 0);
      if (!prepared.base64) {
        showAlert('Image Error', 'Could not read the selected photo.');
        return;
      }
      setPendingPhoto(prepared);
    } catch (err: any) {
      showAlert('Image Error', err?.message || 'Could not process photo.');
    } finally {
      setIsAdjustingPhoto(false);
    }
  };

  const handleRotatePending = async (deg: number) => {
    if (!pendingPhoto || isAdjustingPhoto || isScanning) return;
    setIsAdjustingPhoto(true);
    try {
      const nextDeg = (((pendingPhoto.rotationDeg + deg) % 360) + 360) % 360;
      const rotated = await prepareImageForScan(
        pendingPhoto.baseUri,
        nextDeg,
        pendingPhoto.baseUri
      );
      if (rotated.base64) {
        setPendingPhoto(rotated);
      }
    } catch (err: any) {
      showAlert('Rotate Failed', err?.message || 'Could not rotate image.');
    } finally {
      setIsAdjustingPhoto(false);
    }
  };

  const handleSubmitPendingPhoto = async () => {
    if (!pendingPhoto || isAdjustingPhoto || isScanning) return;
    const photo = pendingPhoto;
    setPendingPhoto(null);
    setFailedPhoto(null);
    setIsScanning(true);
    try {
      const uploadPhoto =
        scanMode === 'fast'
          ? await prepareImageForScan(
              photo.baseUri,
              photo.rotationDeg,
              photo.baseUri,
              FAST_IMAGE_DIM,
              FAST_IMAGE_QUALITY
            )
          : photo;
      const data = await scanMangaImage(uploadPhoto.base64, 'image/jpeg', scanMode);
      try {
        const displayPhoto = await prepareImageForScan(
          photo.baseUri,
          photo.rotationDeg,
          photo.baseUri,
          DISPLAY_IMAGE_DIM,
          DISPLAY_IMAGE_QUALITY
        );
        data.imageUri = displayPhoto.uri || photo.uri;
        data.imageAspectRatio = displayPhoto.aspectRatio || photo.aspectRatio;
      } catch {
        data.imageUri = photo.uri;
        data.imageAspectRatio = photo.aspectRatio;
      }
      setIsScanning(false);
      handleExtracted(data);
    } catch (err: any) {
      setIsScanning(false);
      setFailedPhoto(photo);
      showAlert('Scan Failed', err?.message || 'Error scanning image.');
    }
  };

  const handleTakePhoto = async () => {
    if (isScanning || isAdjustingPhoto) return;
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      showAlert('Permission Denied', 'Camera permission is required.');
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 0.9,
      exif: true,
      base64: false,
    });

    if (!result.canceled && result.assets?.[0]?.uri) {
      await handlePhotoPicked(result.assets[0].uri);
    }
  };

  const handlePickPhoto = async () => {
    if (isScanning || isAdjustingPhoto) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      showAlert('Permission Denied', 'Photo library permission is required.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 0.9,
      exif: true,
      base64: false,
    });

    if (!result.canceled && result.assets?.[0]?.uri) {
      await handlePhotoPicked(result.assets[0].uri);
    }
  };

  const handlePasteClipboard = async () => {
    if (isScanning) return;
    const text = await Clipboard.getStringAsync();
    if (!text.trim()) {
      showAlert('Clipboard Empty', 'No text found in clipboard.');
      return;
    }
    setIsScanning(true);
    try {
      const data = await scanMangaText(text, scanMode);
      setIsScanning(false);
      handleExtracted(data);
    } catch (err: any) {
      setIsScanning(false);
      showAlert('Processing Failed', err?.message || 'Could not process clipboard text.');
    }
  };

  const handleDirectSubmit = async () => {
    if (isScanning) return;
    if (!directText.trim()) {
      showAlert('Empty Input', 'Enter or paste Japanese text.');
      return;
    }
    setIsScanning(true);
    try {
      const data = await scanMangaText(directText, scanMode);
      setIsScanning(false);
      setDirectText('');
      handleExtracted(data);
    } catch (err: any) {
      setIsScanning(false);
      showAlert('Processing Failed', err?.message || 'Could not process text.');
    }
  };

  const handleSaveToCatalog = async () => {
    if (!scanData || isSavingRef.current) return;
    isSavingRef.current = true;
    setIsSaving(true);
    try {
      const { newKanjiCount, updatedKanjiCount, newCompoundCount } = await recordScanData(scanData);
      clearSavedScrollOffset(liveScanKey);
      setShowSummary(false);
      setScanData(null);
      onScanRecorded();
      showAlert(
        'Saved',
        `Catalogued ${newKanjiCount} new Kanji (${updatedKanjiCount} updated) and ${newCompoundCount} new Compounds.`
      );
    } catch (err: any) {
      showAlert('Error', err.message || 'Failed to save.');
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleDiscardSummary = () => {
    confirmAction(
      'Discard Scan',
      'Discard this unsaved scan? It has not been saved to your Catalog or History yet.',
      'Discard',
      () => {
        clearSavedScrollOffset(liveScanKey);
        setShowSummary(false);
        setScanData(null);
      }
    );
  };

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.container}
      contentContainerStyle={styles.content}
      scrollEventThrottle={16}
      onScroll={(e) => setSavedScrollOffset(SCAN_SCROLL_KEY, e.nativeEvent.contentOffset.y)}
    >
      {/* Pending Scan Banner if minimized */}
      {scanData && !isScanning && !showSummary && (
        <View style={styles.heldNoticeBox}>
          <View style={styles.heldNoticeLeft}>
            <Text style={styles.heldNoticeTitle}>Pending Scan Summary</Text>
            <Text style={styles.heldNoticeSubtitle}>
              {scanData.individual.unique.length} Kanji • {scanData.compounds.length} Compounds
              {scanData.blurbs && scanData.blurbs.length > 0
                ? ` • ${scanData.blurbs.length} Blurbs`
                : ''}{' '}
              waiting
            </Text>
          </View>
          <TouchableOpacity style={styles.heldReviewBtn} onPress={() => setShowSummary(true)}>
            <Text style={styles.heldReviewBtnText}>Review</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Retry Banner if last photo scan failed */}
      {failedPhoto && !scanData && !isScanning && !pendingPhoto && (
        <View style={styles.heldNoticeBox}>
          <View style={styles.heldNoticeLeft}>
            <Text style={styles.heldNoticeTitle}>Last Photo Not Scanned</Text>
            <Text style={styles.heldNoticeSubtitle}>
              Your cropped/rotated photo is preserved — tap Retry.
            </Text>
          </View>
          <TouchableOpacity
            style={styles.heldReviewBtn}
            onPress={() => setPendingPhoto(failedPhoto)}
            activeOpacity={0.8}
          >
            <Text style={styles.heldReviewBtnText}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Image Scan Actions */}
      <View style={styles.section}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeader}>Scan Manga Page</Text>
          <Text style={styles.sectionHint}>Auto-orient & rotate preview</Text>
        </View>
        <ScanModeToggle
          mode={scanMode}
          onChange={handleChangeScanMode}
          disabled={isScanning || isAdjustingPhoto}
        />
        {isScanning ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color="#E05666" />
            <Text style={styles.loadingText}>
              {scanMode === 'accurate'
                ? 'Deep-reading Kanji, Compounds & Dialogue...'
                : 'Reading Kanji, Compounds & Dialogue...'}
            </Text>
            <Text style={styles.loadingHint}>Follows right-to-left manga panel order.</Text>
          </View>
        ) : isAdjustingPhoto && !pendingPhoto ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color="#E05666" />
            <Text style={styles.loadingText}>Preparing photo preview...</Text>
          </View>
        ) : (
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.btnPrimary} onPress={handleTakePhoto} activeOpacity={0.8}>
              <Text style={styles.btnPrimaryText}>Take Photo</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.btnSecondary} onPress={handlePickPhoto} activeOpacity={0.8}>
              <Text style={styles.btnSecondaryText}>Select Photo</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* Text Input */}
      <View style={styles.section}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeader}>Direct Text Input</Text>
          <Text style={styles.sectionHint}>Clipboard / Live Text</Text>
        </View>
        <TouchableOpacity
          style={[styles.btnOutline, isScanning && styles.btnDisabled]}
          onPress={handlePasteClipboard}
          disabled={isScanning}
          activeOpacity={0.8}
        >
          <Text style={styles.btnOutlineText}>Paste from Clipboard</Text>
        </TouchableOpacity>

        <TextInput
          style={styles.textInput}
          multiline
          editable={!isScanning}
          placeholder="Or type/paste Japanese text directly..."
          placeholderTextColor="#666"
          value={directText}
          onChangeText={setDirectText}
        />
        <TouchableOpacity
          style={[styles.btnPrimary, isScanning && styles.btnDisabled]}
          onPress={handleDirectSubmit}
          disabled={isScanning}
          activeOpacity={0.8}
        >
          <Text style={styles.btnPrimaryText}>Catalog from Text</Text>
        </TouchableOpacity>
      </View>

      {/* Pre-Scan Photo Preview & Rotate Sheet */}
      <Modal
        visible={pendingPhoto !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPendingPhoto(null)}
      >
        <View style={styles.previewModalRoot}>
          <View style={styles.previewBackdrop} />
          <View style={styles.previewSheet}>
            <View style={styles.previewHeader}>
              <View>
                <Text style={styles.previewTitle}>Check Orientation</Text>
                <Text style={styles.previewSubtitle}>
                  Ensure text is upright before scanning
                </Text>
              </View>
              <TouchableOpacity
                style={styles.previewCancelPill}
                onPress={() => setPendingPhoto(null)}
                activeOpacity={0.7}
              >
                <Text style={styles.previewCancelPillText}>Cancel</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.previewCanvasWrap}>
              {pendingPhoto ? (
                <Image
                  source={{ uri: pendingPhoto.uri }}
                  style={styles.previewImage}
                  resizeMode="contain"
                />
              ) : null}
              {isAdjustingPhoto ? (
                <View style={styles.previewSpinOverlay}>
                  <ActivityIndicator size="large" color="#E05666" />
                </View>
              ) : null}
            </View>

            <View style={styles.rotateBar}>
              <TouchableOpacity
                style={[styles.rotateBtn, isAdjustingPhoto && styles.btnDisabled]}
                onPress={() => handleRotatePending(-90)}
                disabled={isAdjustingPhoto}
                activeOpacity={0.75}
              >
                <Text style={styles.rotateBtnText}>⟲ Rotate 90° Left</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.rotateBtn, isAdjustingPhoto && styles.btnDisabled]}
                onPress={() => handleRotatePending(90)}
                disabled={isAdjustingPhoto}
                activeOpacity={0.75}
              >
                <Text style={styles.rotateBtnText}>⟳ Rotate 90° Right</Text>
              </TouchableOpacity>
            </View>

            <ScanModeToggle
              mode={scanMode}
              onChange={handleChangeScanMode}
              disabled={isAdjustingPhoto || isScanning}
              compact
            />

            <TouchableOpacity
              style={[styles.scanConfirmBtn, isAdjustingPhoto && styles.btnDisabled]}
              onPress={handleSubmitPendingPhoto}
              disabled={isAdjustingPhoto}
              activeOpacity={0.85}
            >
              <Text style={styles.scanConfirmBtnText}>Scan Page</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <ScanSummaryModal
        key={liveScanKey}
        persistKey={scanData ? liveScanKey : undefined}
        visible={showSummary}
        scanData={scanData}
        onSave={handleSaveToCatalog}
        onCancel={handleDiscardSummary}
        isSaving={isSaving}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#111113',
  },
  content: {
    padding: 16,
    gap: 16,
  },
  heldNoticeBox: {
    backgroundColor: '#231418',
    borderWidth: 1,
    borderColor: '#E05666',
    borderRadius: 8,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heldNoticeLeft: {
    flex: 1,
    marginRight: 10,
  },
  heldNoticeTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#FFF',
  },
  heldNoticeSubtitle: {
    fontSize: 12,
    color: '#E05666',
    marginTop: 2,
  },
  heldReviewBtn: {
    backgroundColor: '#E05666',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 6,
  },
  heldReviewBtnText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: 'bold',
  },
  section: {
    backgroundColor: '#1A1A1E',
    borderRadius: 8,
    padding: 14,
    borderWidth: 1,
    borderColor: '#26262C',
    gap: 10,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8A8A9A',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionHint: {
    fontSize: 11,
    color: '#666675',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
  },
  btnPrimary: {
    flex: 1,
    backgroundColor: '#E05666',
    paddingVertical: 12,
    borderRadius: 6,
    alignItems: 'center',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  btnPrimaryText: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: 'bold',
  },
  btnSecondary: {
    flex: 1,
    backgroundColor: '#26262E',
    paddingVertical: 12,
    borderRadius: 6,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#363642',
  },
  btnSecondaryText: {
    color: '#DDD',
    fontSize: 14,
    fontWeight: '600',
  },
  btnOutline: {
    backgroundColor: '#222228',
    paddingVertical: 10,
    borderRadius: 6,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#33333E',
  },
  btnOutlineText: {
    color: '#9A9AB0',
    fontSize: 13,
    fontWeight: '600',
  },
  textInput: {
    backgroundColor: '#111113',
    borderRadius: 6,
    padding: 10,
    color: '#FFF',
    fontSize: 16,
    minHeight: 80,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: '#26262C',
  },
  loadingBox: {
    paddingVertical: 16,
    alignItems: 'center',
    gap: 6,
  },
  loadingText: {
    color: '#EEE',
    fontSize: 13,
    fontWeight: '600',
  },
  loadingHint: {
    color: '#777',
    fontSize: 11,
  },
  previewModalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  previewBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.78)',
  },
  previewSheet: {
    backgroundColor: '#16161A',
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    height: '86%',
    paddingTop: 16,
    paddingHorizontal: 16,
    paddingBottom: 24,
    borderTopWidth: 1,
    borderColor: '#26262E',
    gap: 12,
  },
  previewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  previewTitle: {
    fontSize: 17,
    fontWeight: 'bold',
    color: '#FFF',
  },
  previewSubtitle: {
    fontSize: 12,
    color: '#8A8A9A',
    marginTop: 2,
  },
  previewCancelPill: {
    backgroundColor: '#26262E',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
  },
  previewCancelPillText: {
    color: '#DDD',
    fontSize: 12,
    fontWeight: '600',
  },
  previewCanvasWrap: {
    flex: 1,
    backgroundColor: '#0D0D11',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#26262E',
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewImage: {
    width: '100%',
    height: '100%',
  },
  previewSpinOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(13, 13, 17, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  rotateBar: {
    flexDirection: 'row',
    gap: 10,
  },
  rotateBtn: {
    flex: 1,
    backgroundColor: '#22222A',
    borderWidth: 1,
    borderColor: '#32323E',
    paddingVertical: 11,
    borderRadius: 6,
    alignItems: 'center',
  },
  rotateBtnText: {
    color: '#EEE',
    fontSize: 13,
    fontWeight: '600',
  },
  scanConfirmBtn: {
    backgroundColor: '#E05666',
    paddingVertical: 13,
    borderRadius: 6,
    alignItems: 'center',
  },
  scanConfirmBtnText: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: 'bold',
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#131317',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#25252E',
    paddingVertical: 8,
    paddingHorizontal: 10,
    gap: 8,
  },
  modeRowCompact: {
    paddingVertical: 7,
  },
  modeLabelWrap: {
    flex: 1,
  },
  modeLabel: {
    color: '#D8D8E4',
    fontSize: 12,
    fontWeight: '700',
  },
  modeDesc: {
    color: '#7A7A8E',
    fontSize: 10,
    marginTop: 1,
  },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: '#1B1B22',
    borderRadius: 6,
    padding: 2,
    borderWidth: 1,
    borderColor: '#2B2B36',
    gap: 2,
  },
  modeOption: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeOptionActive: {
    backgroundColor: '#E05666',
  },
  modeOptionText: {
    color: '#8E8EA0',
    fontSize: 12,
    fontWeight: '600',
  },
  modeOptionTextActive: {
    color: '#FFF',
    fontWeight: '700',
  },
});
