import { isTizenRuntime } from '../services/urlParser';

export interface ProbedTrack {
  streamIndex: number;
  codec: string;
  language: string;
  title: string;
  channels?: number;
  isDefault: boolean;
  forced: boolean;
}

export interface MediaProbe {
  duration: number;
  container: string;
  video: { codec: string; pixFmt: string } | null;
  audio: ProbedTrack[];
  subtitles: ProbedTrack[];
}

interface Cue {
  start: number;
  end: number;
  text: string;
}

type SessionEvent = { type: 'start'; seconds: number } | ({ type: 'cue'; track: number } & Cue);

// Lets the dev server close this tab's previous stream before it opens the next one
const CLIENT_ID = Math.random().toString(36).slice(2);

/** Lists the tracks inside a movie file. Returns null when FFmpeg is unavailable or cannot read it. */
export async function probeMedia(url: string): Promise<MediaProbe | null> {
  if (!import.meta.env.DEV || isTizenRuntime() || !/^https?:/i.test(url)) return null;
  try {
    const res = await fetch(`/__iptv_probe?client=${CLIENT_ID}&url=${encodeURIComponent(url)}`);
    if (!res.ok) return null;
    const probe = (await res.json()) as MediaProbe;
    return probe.video ? probe : null;
  } catch {
    return null;
  }
}

export function canPlayDirectly(probe: MediaProbe): boolean {
  return (
    /mp4|webm/.test(probe.container) &&
    probe.audio.length <= 1 &&
    probe.subtitles.length === 0 &&
    probe.audio.every((a) => ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(a.codec)) &&
    !needsVideoTranscode(probe)
  );
}

export function needsVideoTranscode(probe: MediaProbe): boolean {
  const { codec, pixFmt } = probe.video!;
  if (codec === 'h264') return !/^yuvj?420p$/.test(pixFmt);
  const types: Record<string, string> = {
    hevc: pixFmt.includes('10') ? 'hvc1.2.4.L153.B0' : 'hvc1.1.6.L153.B0',
    av1: 'av01.0.12M.08',
    vp9: 'vp09.00.50.08',
  };
  const type = types[codec];
  return !type || !document.createElement('video').canPlayType(`video/mp4; codecs="${type}"`);
}

/** One FFmpeg run: a video stream beginning at `start`, plus the subtitle cues that belong to it. */
export class FfmpegSession {
  readonly src: string;
  /** Movie position that corresponds to video.currentTime === 0 */
  offset: number;
  private events: EventSource;
  private cues = new Map<number, Cue[]>();

  constructor(
    url: string,
    probe: MediaProbe,
    options: { start: number; audio?: number; transcode: boolean }
  ) {
    const sid = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const params = new URLSearchParams({
      sid,
      client: CLIENT_ID,
      url,
      start: String(options.start),
      codec: probe.video!.codec,
      subs: probe.subtitles.map((s) => s.streamIndex).join(','),
    });
    if (options.audio !== undefined) params.set('audio', String(options.audio));
    if (options.transcode) params.set('transcode', '1');
    this.src = `/__iptv_play?${params.toString()}`;
    this.offset = options.start;

    this.events = new EventSource(`/__iptv_events?sid=${sid}`);
    this.events.onmessage = (message) => {
      const event = JSON.parse(message.data as string) as SessionEvent;
      if (event.type === 'start') {
        this.offset = event.seconds;
        return;
      }
      const list = this.cues.get(event.track) || [];
      list.push({ start: event.start, end: event.end, text: event.text });
      this.cues.set(event.track, list);
    };
  }

  textAt(track: number, seconds: number): string {
    return (this.cues.get(track) || [])
      .filter((cue) => cue.start <= seconds && seconds < cue.end)
      .map((cue) => cue.text)
      .join('\n');
  }

  close(): void {
    this.events.close();
  }
}
