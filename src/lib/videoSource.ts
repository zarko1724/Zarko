import type { MediaSource } from '../../shared/types';

export function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  // Support pasting full invite URLs like https://domain/room/abc123
  const roomMatch = trimmed.match(/\/room\/([a-zA-Z0-9_-]{3,32})/i);
  if (roomMatch && roomMatch[1]) {
    return roomMatch[1];
  }

  return trimmed.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
}

export function extractYouTubeId(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      if (url.pathname === '/watch') {
        const v = url.searchParams.get('v');
        return v && /^[a-zA-Z0-9_-]{6,20}$/.test(v) ? v : null;
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
        return /^[a-zA-Z0-9_-]{6,20}$/.test(parts[1]) ? parts[1] : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeEmbedUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    // Vimeo standard link -> player.vimeo.com/video/:id
    if (host === 'vimeo.com') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id && /^\d+$/.test(id)) {
        return `https://player.vimeo.com/video/${id}`;
      }
    }

    // Dailymotion standard link -> dailymotion.com/embed/video/:id
    if (host === 'dailymotion.com' && url.pathname.startsWith('/video/')) {
      const id = url.pathname.split('/video/')[1]?.split('_')[0];
      if (id) {
        return `https://www.dailymotion.com/embed/video/${id}`;
      }
    }

    return url.toString();
  } catch {
    return null;
  }
}

export function parseVideoUrl(rawInput: string): MediaSource | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  // 1. YouTube
  const ytId = extractYouTubeId(parsed.toString());
  if (ytId) {
    return {
      type: 'youtube',
      url: parsed.toString(),
      videoId: ytId,
      title: 'YouTube Video',
    };
  }

  const pathnameLower = parsed.pathname.toLowerCase();

  // 2. HLS (.m3u8)
  if (pathnameLower.endsWith('.m3u8') || parsed.search.toLowerCase().includes('.m3u8')) {
    return {
      type: 'hls',
      url: parsed.toString(),
      title: decodeFileName(parsed.pathname) || 'HLS Stream',
    };
  }

  // 3. Direct HTML5 Video (.mp4, .webm, .ogg, .mov, .m4v)
  if (/\.(mp4|webm|ogg|ogv|mov|m4v)(\?.*)?$/i.test(pathnameLower)) {
    return {
      type: 'html5',
      url: parsed.toString(),
      title: decodeFileName(parsed.pathname) || 'Direct Video',
    };
  }

  // 4. Generic Embeddable Player (Vimeo, Dailymotion, or any embed URL)
  const embedUrl = normalizeEmbedUrl(parsed.toString());
  if (!embedUrl) return null;

  return {
    type: 'iframe',
    url: embedUrl,
    title: parsed.hostname.replace(/^www\./, ''),
  };
}

function decodeFileName(pathname: string): string {
  const segment = pathname.split('/').filter(Boolean).pop();
  if (!segment) return '';
  try {
    return decodeURIComponent(segment).slice(0, 80);
  } catch {
    return segment.slice(0, 80);
  }
}
