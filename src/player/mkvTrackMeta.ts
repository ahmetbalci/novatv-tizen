import { resolveNetworkUrl } from '../services/urlParser';

export interface MkvTrackMeta {
  trackNumber: number;
  trackType: 'audio' | 'subtitle';
  language?: string;
  languageIetf?: string;
  name?: string;
  codecId?: string;
  forced?: boolean;
  defaultTrack?: boolean;
}

export interface MkvMetadataResult {
  audio: MkvTrackMeta[];
  subtitles: MkvTrackMeta[];
}

// Matroska / EBML Element IDs
const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_SEEK_HEAD = 0x114d9b74;
const ID_SEEK = 0x4dbb;
const ID_SEEK_ID = 0x53ab;
const ID_SEEK_POSITION = 0x53ac;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_FLAG_DEFAULT = 0x88;
const ID_FLAG_FORCED = 0x55aa;
const ID_NAME = 0x536e;
const ID_LANGUAGE = 0x22b59c;
const ID_LANGUAGE_IETF = 0x22b59d;
const ID_CODEC_ID = 0x86;

const INITIAL_RANGE_BYTES = 262144; // 256 KB covers Tracks header on ~95% of MKVs
const SEEK_TRACKS_RANGE_BYTES = 98304; // 96 KB when Tracks is referenced by SeekHead

interface VintRead {
  value: number;
  length: number;
}

function readElementId(buf: Uint8Array, offset: number): VintRead | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first === 0) return null;

  let mask = 0x80;
  let length = 1;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 4 || offset + length > buf.length) return null;

  let value = first;
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[offset + i];
  }
  return { value, length };
}

function readElementSize(buf: Uint8Array, offset: number): VintRead | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first === 0) return null;

  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > buf.length) return null;

  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = buf[offset + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }

  return { value: allOnes ? -1 : value, length };
}

function readUint(buf: Uint8Array, offset: number, length: number): number {
  let val = 0;
  const end = Math.min(buf.length, offset + length);
  for (let i = offset; i < end; i++) {
    val = val * 256 + buf[i];
  }
  return val;
}

function decodeUtf8(buf: Uint8Array, offset: number, length: number): string {
  const end = Math.min(buf.length, offset + length);
  const slice = buf.subarray(offset, end);
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8').decode(slice).replace(/\0+$/, '').trim();
    } catch {
      // Fallback below
    }
  }
  let out = '';
  let i = 0;
  while (i < slice.length) {
    const c = slice[i++];
    if (c === 0) break;
    if (c < 0x80) {
      out += String.fromCharCode(c);
    } else if (c >= 0xc0 && c < 0xe0 && i < slice.length) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (slice[i++] & 0x3f));
    } else if (c >= 0xe0 && c < 0xf0 && i + 1 < slice.length) {
      out += String.fromCharCode(
        ((c & 0x0f) << 12) | ((slice[i++] & 0x3f) << 6) | (slice[i++] & 0x3f)
      );
    } else {
      i++;
    }
  }
  return out.trim();
}

function parseTrackEntry(buf: Uint8Array, start: number, end: number): MkvTrackMeta | null {
  let pos = start;
  let trackNumber = 0;
  let trackTypeNum = 0;
  let language: string | undefined;
  let languageIetf: string | undefined;
  let name: string | undefined;
  let codecId: string | undefined;
  let forced = false;
  let defaultTrack = false;

  while (pos < end) {
    const id = readElementId(buf, pos);
    if (!id) break;
    pos += id.length;
    const sz = readElementSize(buf, pos);
    if (!sz || sz.value < 0) break;
    pos += sz.length;
    const elemEnd = Math.min(end, pos + sz.value);

    switch (id.value) {
      case ID_TRACK_NUMBER:
        trackNumber = readUint(buf, pos, elemEnd - pos);
        break;
      case ID_TRACK_TYPE:
        trackTypeNum = readUint(buf, pos, elemEnd - pos);
        break;
      case ID_FLAG_DEFAULT:
        defaultTrack = readUint(buf, pos, elemEnd - pos) === 1;
        break;
      case ID_FLAG_FORCED:
        forced = readUint(buf, pos, elemEnd - pos) === 1;
        break;
      case ID_LANGUAGE:
        language = decodeUtf8(buf, pos, elemEnd - pos);
        break;
      case ID_LANGUAGE_IETF:
        languageIetf = decodeUtf8(buf, pos, elemEnd - pos);
        break;
      case ID_NAME:
        name = decodeUtf8(buf, pos, elemEnd - pos);
        break;
      case ID_CODEC_ID:
        codecId = decodeUtf8(buf, pos, elemEnd - pos);
        break;
      default:
        break;
    }
    pos = elemEnd;
  }

  if (trackTypeNum !== 2 && trackTypeNum !== 17) return null;
  return {
    trackNumber,
    trackType: trackTypeNum === 2 ? 'audio' : 'subtitle',
    language,
    languageIetf,
    name,
    codecId,
    forced,
    defaultTrack,
  };
}

export function parseTracksElement(buf: Uint8Array, start: number, end: number): MkvMetadataResult {
  const audio: MkvTrackMeta[] = [];
  const subtitles: MkvTrackMeta[] = [];
  let pos = start;

  while (pos < end) {
    const id = readElementId(buf, pos);
    if (!id) break;
    pos += id.length;
    const sz = readElementSize(buf, pos);
    if (!sz || sz.value < 0) break;
    pos += sz.length;
    const elemEnd = Math.min(end, pos + sz.value);

    if (id.value === ID_TRACK_ENTRY) {
      const entry = parseTrackEntry(buf, pos, elemEnd);
      if (entry) {
        if (entry.trackType === 'audio') audio.push(entry);
        else subtitles.push(entry);
      }
    }
    pos = elemEnd;
  }

  return { audio, subtitles };
}

function parseSeekHeadForTracks(buf: Uint8Array, start: number, end: number): number | null {
  let pos = start;
  while (pos < end) {
    const id = readElementId(buf, pos);
    if (!id) break;
    pos += id.length;
    const sz = readElementSize(buf, pos);
    if (!sz || sz.value < 0) break;
    pos += sz.length;
    const elemEnd = Math.min(end, pos + sz.value);

    if (id.value === ID_SEEK) {
      let sp = pos;
      let seekId = 0;
      let seekPos = -1;
      while (sp < elemEnd) {
        const sid = readElementId(buf, sp);
        if (!sid) break;
        sp += sid.length;
        const ssz = readElementSize(buf, sp);
        if (!ssz || ssz.value < 0) break;
        sp += ssz.length;
        const send = Math.min(elemEnd, sp + ssz.value);
        if (sid.value === ID_SEEK_ID) {
          seekId = readUint(buf, sp, send - sp);
        } else if (sid.value === ID_SEEK_POSITION) {
          seekPos = readUint(buf, sp, send - sp);
        }
        sp = send;
      }
      if (seekId === ID_TRACKS && seekPos >= 0) {
        return seekPos;
      }
    }
    pos = elemEnd;
  }
  return null;
}

export function parseMkvHeaderBuffer(buf: Uint8Array): {
  tracks: MkvMetadataResult | null;
  tracksFileOffset: number | null;
} {
  // Check EBML magic bytes: 1A 45 DF A3
  if (
    buf.length < 16 ||
    buf[0] !== 0x1a ||
    buf[1] !== 0x45 ||
    buf[2] !== 0xdf ||
    buf[3] !== 0xa3
  ) {
    return { tracks: null, tracksFileOffset: null };
  }

  let pos = 0;
  let segmentDataStart = -1;
  let segmentEnd = buf.length;

  // Step over top-level EBML header to find Segment
  while (pos < buf.length) {
    const id = readElementId(buf, pos);
    if (!id) break;
    pos += id.length;
    const sz = readElementSize(buf, pos);
    if (!sz) break;
    pos += sz.length;

    if (id.value === ID_SEGMENT) {
      segmentDataStart = pos;
      segmentEnd = sz.value > 0 ? Math.min(buf.length, pos + sz.value) : buf.length;
      break;
    }
    if (sz.value < 0) break;
    pos += sz.value;
    if (id.value !== ID_EBML) continue;
  }

  if (segmentDataStart < 0) {
    return { tracks: null, tracksFileOffset: null };
  }

  let tracksSeekPos: number | null = null;
  pos = segmentDataStart;
  while (pos < segmentEnd) {
    const id = readElementId(buf, pos);
    if (!id) break;
    pos += id.length;
    const sz = readElementSize(buf, pos);
    if (!sz) break;
    pos += sz.length;

    if (id.value === ID_TRACKS) {
      const elemEnd = sz.value > 0 ? Math.min(segmentEnd, pos + sz.value) : segmentEnd;
      // Only parse if entire Tracks element is present (or at least some entries exist)
      const parsed = parseTracksElement(buf, pos, elemEnd);
      if (parsed.subtitles.length > 0 || parsed.audio.length > 0) {
        return { tracks: parsed, tracksFileOffset: null };
      }
      return { tracks: null, tracksFileOffset: pos - id.length - sz.length };
    }

    if (id.value === ID_SEEK_HEAD && sz.value > 0) {
      const elemEnd = Math.min(segmentEnd, pos + sz.value);
      const rel = parseSeekHeadForTracks(buf, pos, elemEnd);
      if (rel !== null) tracksSeekPos = rel;
    }

    if (sz.value < 0) break;
    // Stop scanning once we hit Cluster (0x1F43B675) — use SeekHead offset if available
    if (id.value === 0x1f43b675) break;
    pos += sz.value;
  }

  if (tracksSeekPos !== null) {
    return { tracks: null, tracksFileOffset: segmentDataStart + tracksSeekPos };
  }
  return { tracks: null, tracksFileOffset: null };
}

export function formatMkvCodecShort(codecId?: string): string {
  if (!codecId) return '';
  const c = codecId.toUpperCase();
  if (c.includes('UTF8') || c.includes('SRT')) return 'SRT';
  if (c.includes('ASS') || c.includes('SSA')) return 'ASS';
  if (c.includes('WEBVTT') || c.includes('VTT')) return 'VTT';
  if (c.includes('PGS')) return 'PGS';
  if (c.includes('VOBSUB')) return 'VOBSUB';
  return '';
}

async function fetchRangeBytes(
  url: string,
  start: number,
  end: number,
  timeoutMs = 4500
): Promise<Uint8Array | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Range: `bytes=${start}-${end}` },
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok && res.status !== 206) return null;
    // Guard against servers ignoring Range and returning the whole multi-GB movie
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (res.status === 200 && contentLength > 2 * 1024 * 1024) {
      controller?.abort();
      return null;
    }
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches the Matroska (MKV) Tracks header via a tiny HTTP Range request to recover
 * modern BCP-47 LanguageIETF, Track Name, and Forced flags that Samsung AVPlay's
 * built-in MKV demuxer omits on TEXT subtitle tracks.
 */
export async function fetchMkvTrackMetadata(
  streamUrl: string,
  useDevProxy = false
): Promise<MkvMetadataResult | null> {
  if (!streamUrl) return null;
  const fetchUrl = resolveNetworkUrl(streamUrl, useDevProxy);

  const headBuf = await fetchRangeBytes(fetchUrl, 0, INITIAL_RANGE_BYTES - 1);
  if (!headBuf) return null;

  const firstPass = parseMkvHeaderBuffer(headBuf);
  if (firstPass.tracks) return firstPass.tracks;

  // If SeekHead pointed to Tracks later in the file (e.g., at the end of MKV), fetch that exact slice
  if (firstPass.tracksFileOffset !== null && firstPass.tracksFileOffset > 0) {
    const slice = await fetchRangeBytes(
      fetchUrl,
      firstPass.tracksFileOffset,
      firstPass.tracksFileOffset + SEEK_TRACKS_RANGE_BYTES - 1
    );
    if (!slice) return null;
    const id = readElementId(slice, 0);
    if (!id || id.value !== ID_TRACKS) return null;
    const sz = readElementSize(slice, id.length);
    if (!sz) return null;
    const start = id.length + sz.length;
    const end = sz.value > 0 ? Math.min(slice.length, start + sz.value) : slice.length;
    const parsed = parseTracksElement(slice, start, end);
    if (parsed.subtitles.length > 0 || parsed.audio.length > 0) {
      return parsed;
    }
  }

  return null;
}
