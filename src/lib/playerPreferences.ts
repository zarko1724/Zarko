const CAPTIONS_PREF_KEY = 'zarko_player_captions';
const QUALITY_PREF_KEY = 'zarko_player_quality';

export interface QualityOption {
  id: string; // 'auto' or rendition key (e.g. 'hd1080', 'hd720', 'source')
  label: string; // 'Auto', '1080p', '720p', '480p', etc.
  height: number; // numeric height for matching/sorting (0 for auto)
}

export const YOUTUBE_QUALITY_META: Record<string, { label: string; height: number }> = {
  highres: { label: '2160p+', height: 2160 },
  hd2160: { label: '2160p', height: 2160 },
  hd1440: { label: '1440p', height: 1440 },
  hd1080: { label: '1080p', height: 1080 },
  hd720: { label: '720p', height: 720 },
  large: { label: '480p', height: 480 },
  medium: { label: '360p', height: 360 },
  small: { label: '240p', height: 240 },
  tiny: { label: '144p', height: 144 },
};

export function formatHeightAsQualityLabel(height: number): string {
  if (!Number.isFinite(height) || height <= 0) return 'Original';
  if (height >= 2100) return '2160p';
  if (height >= 1400) return '1440p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 460) return '480p';
  if (height >= 340) return '360p';
  if (height >= 220) return '240p';
  return `${Math.round(height)}p`;
}

export function getSavedCaptionPreference(): boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(CAPTIONS_PREF_KEY);
    if (val === 'true') return true;
    if (val === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

export function saveCaptionPreference(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CAPTIONS_PREF_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

export function getSavedQualityPreference(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(QUALITY_PREF_KEY);
    return val && val !== 'auto' ? val : null;
  } catch {
    return null;
  }
}

export function saveQualityPreference(labelOrAuto: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!labelOrAuto || labelOrAuto.toLowerCase() === 'auto') {
      window.localStorage.removeItem(QUALITY_PREF_KEY);
    } else {
      window.localStorage.setItem(QUALITY_PREF_KEY, labelOrAuto);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Given available quality options (excluding 'auto') and a saved label like '1080p',
 * returns the exact match or highest available rendition <= saved height.
 */
export function resolvePreferredQualityOption(
  renditions: QualityOption[],
  savedLabel: string | null
): QualityOption | null {
  if (!savedLabel || renditions.length === 0) return null;
  const exact = renditions.find((r) => r.label === savedLabel);
  if (exact) return exact;

  const targetHeight = parseInt(savedLabel.replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(targetHeight) || targetHeight <= 0) return null;

  const sortedDesc = [...renditions].sort((a, b) => b.height - a.height);
  const bestAtOrBelow = sortedDesc.find((r) => r.height <= targetHeight);
  return bestAtOrBelow || sortedDesc[sortedDesc.length - 1] || null;
}
