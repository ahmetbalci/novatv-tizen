import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Plugin } from 'vite';

/**
 * PC browser testing only: browsers do not expose the audio/subtitle tracks inside MKV/MP4 files and
 * cannot decode AC3/DTS. FFmpeg lists the tracks, converts the chosen audio to AAC and extracts text
 * subtitles. On Samsung TVs AVPlay does all of this natively and none of this code is used.
 *
 * One FFmpeg process produces video and subtitles together, because IPTV accounts often allow only a
 * single connection. It reads through /__iptv_proxy, so there is one network path for everything.
 */

const TEXT_SUBTITLES = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  channels?: number;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}

interface Session {
  events: string[];
  client?: ServerResponse;
  process?: ChildProcess;
  owner?: string;
}

const toolPaths = new Map<string, string>();

function findTool(name: 'ffmpeg' | 'ffprobe'): string | null {
  const known = toolPaths.get(name);
  if (known) return known;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [exe];
  // A freshly installed winget package is not on the PATH of terminals that are already open
  const packages = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  if (process.env.LOCALAPPDATA && existsSync(packages)) {
    for (const pkg of readdirSync(packages).filter((d) => d.startsWith('Gyan.FFmpeg'))) {
      for (const build of readdirSync(path.join(packages, pkg))) {
        candidates.push(path.join(packages, pkg, build, 'bin', exe));
      }
    }
  }
  for (const candidate of candidates) {
    if (spawnSync(candidate, ['-version'], { windowsHide: true }).status === 0) {
      toolPaths.set(name, candidate);
      return candidate;
    }
  }
  return null;
}

function parseVttTime(raw: string): number {
  return raw.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

function readVttCues(
  stream: Readable,
  onCue: (cue: { start: number; end: number; text: string }) => void
): void {
  let pending = '';
  const flush = (block: string) => {
    const lines = block.split('\n');
    const timing = lines.findIndex((l) => l.includes('-->'));
    if (timing < 0) return;
    const [start, end] = lines[timing].split('-->').map((t) => parseVttTime(t.trim().split(' ')[0]));
    const text = lines.slice(timing + 1).join('\n').trim();
    if (text) onCue({ start, end, text });
  };
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk.replace(/\r/g, '');
    const blocks = pending.split('\n\n');
    pending = blocks.pop() || '';
    blocks.forEach(flush);
  });
  stream.on('end', () => flush(pending));
}

/** Reads the timestamp of the first video packet, i.e. the keyframe where playback really starts. */
function readFirstTimestamp(stream: Readable, onStart: (seconds: number) => void): void {
  let text = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => (text += chunk));
  stream.on('end', () => {
    const base = text.match(/^#tb 0: (\d+)\/(\d+)/m);
    const packet = text.match(/^0,\s*(-?\d+),\s*(-?\d+),/m);
    if (base && packet) onStart((Number(packet[2]) * Number(base[1])) / Number(base[2]));
  });
}

export function ffmpegMediaPlugin(): Plugin {
  return {
    name: 'ffmpeg-media',
    configureServer(server) {
      const sessions = new Map<string, Session>();

      const getSession = (id: string): Session => {
        let session = sessions.get(id);
        if (!session) {
          session = { events: [] };
          sessions.set(id, session);
        }
        return session;
      };

      const send = (session: Session, event: object) => {
        const line = `data: ${JSON.stringify(event)}\n\n`;
        session.events.push(line);
        session.client?.write(line);
      };

      const inputUrl = (target: string, params: URLSearchParams) => {
        const address = server.httpServer?.address();
        const port = address && typeof address === 'object' ? address.port : 5173;
        return `http://localhost:${port}/__iptv_proxy?client=${encodeURIComponent(params.get('client') || '')}&url=${encodeURIComponent(target)}`;
      };
      const childEnv = { ...process.env, no_proxy: 'localhost', NO_PROXY: 'localhost' };

      const route = (
        name: string,
        handler: (params: URLSearchParams, req: IncomingMessage, res: ServerResponse) => void
      ) => {
        server.middlewares.use(name, (req, res) => {
          // These routes start processes, so never serve them to other devices on the network
          const remote = req.socket.remoteAddress || '';
          if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
            res.statusCode = 403;
            res.end();
            return;
          }
          handler(new URL(req.url || '/', 'http://localhost').searchParams, req, res);
        });
      };

      const validTarget = (params: URLSearchParams, res: ServerResponse): string | null => {
        const target = params.get('url') || '';
        if (/^https?:\/\//i.test(target)) return target;
        res.statusCode = 400;
        res.end('Invalid url');
        return null;
      };

      route('/__iptv_probe', (params, _req, res) => {
        const target = validTarget(params, res);
        if (!target) return;
        const ffprobe = findTool('ffprobe');
        if (!ffprobe || !findTool('ffmpeg')) {
          res.statusCode = 501;
          res.end('FFmpeg not installed');
          return;
        }
        const child = spawn(
          ffprobe,
          ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', inputUrl(target, params)],
          { windowsHide: true, env: childEnv, stdio: ['ignore', 'pipe', 'ignore'] }
        );
        const timer = setTimeout(() => child.kill(), 30000);
        let json = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => (json += chunk));
        res.on('close', () => child.kill());
        child.on('close', (code) => {
          clearTimeout(timer);
          if (res.destroyed) return;
          if (code !== 0) {
            res.statusCode = 502;
            res.end('Probe failed');
            return;
          }
          const data = JSON.parse(json) as {
            streams?: ProbeStream[];
            format?: { duration?: string; format_name?: string };
          };
          const streams = data.streams || [];
          const describe = (s: ProbeStream) => ({
            streamIndex: s.index,
            codec: s.codec_name || '',
            language: s.tags?.language || '',
            title: s.tags?.title || '',
            channels: s.channels,
            isDefault: s.disposition?.default === 1,
            forced: s.disposition?.forced === 1,
          });
          const video = streams.find(
            (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1
          );
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              duration: Number(data.format?.duration) || 0,
              container: data.format?.format_name || '',
              video: video ? { codec: video.codec_name || '', pixFmt: video.pix_fmt || '' } : null,
              audio: streams.filter((s) => s.codec_type === 'audio').map(describe),
              subtitles: streams
                .filter((s) => s.codec_type === 'subtitle' && TEXT_SUBTITLES.has(s.codec_name || ''))
                .map(describe),
            })
          );
        });
      });

      // Subtitle cues and the real start position of a running playback session
      route('/__iptv_events', (params, _req, res) => {
        const id = params.get('sid') || '';
        const session = getSession(id);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        session.events.forEach((line) => res.write(line));
        session.client = res;
        res.on('close', () => {
          session.process?.kill();
          sessions.delete(id);
        });
      });

      route('/__iptv_play', (params, _req, res) => {
        const target = validTarget(params, res);
        if (!target) return;
        const ffmpeg = findTool('ffmpeg');
        if (!ffmpeg) {
          res.statusCode = 501;
          res.end();
          return;
        }
        const session = getSession(params.get('sid') || '');
        session.owner = params.get('client') || '';
        for (const other of sessions.values()) {
          if (other.owner === session.owner) other.process?.kill();
        }
        session.events = [];

        const start = Math.max(0, Number(params.get('start')) || 0);
        const audio = params.get('audio');
        const subtitles = (params.get('subs') || '').split(',').filter((s) => /^\d+$/.test(s));
        const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts'];
        if (start > 0) args.push('-noaccurate_seek', '-ss', String(start));
        args.push('-i', inputUrl(target, params), '-map', '0:V:0');
        if (audio && /^\d+$/.test(audio)) args.push('-map', `0:${audio}`);
        if (params.get('transcode') === '1') {
          args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p');
          args.push('-vf', "scale=-2:'min(1080,ih)'", '-g', '96');
        } else {
          args.push('-c:v', 'copy');
          if (params.get('codec') === 'hevc') args.push('-tag:v', 'hvc1');
        }
        args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-avoid_negative_ts', 'make_zero');
        args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
        args.push('-map', '0:V:0', '-c', 'copy', '-frames:v', '1', '-f', 'framecrc', 'pipe:3');
        subtitles.forEach((index, n) => {
          args.push('-map', `0:${index}`, '-c:s', 'webvtt', '-flush_packets', '1');
          args.push('-f', 'webvtt', `pipe:${4 + n}`);
        });

        const child = spawn(ffmpeg, args, {
          windowsHide: true,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'ignore', 'pipe', ...subtitles.map(() => 'pipe' as const)],
        });
        session.process = child;
        const pipes = child.stdio as unknown as Readable[];
        readFirstTimestamp(pipes[3], (seconds) => send(session, { type: 'start', seconds }));
        subtitles.forEach((index, n) => {
          readVttCues(pipes[4 + n], (cue) =>
            send(session, { type: 'cue', track: Number(index), ...cue })
          );
        });

        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
        pipes[1].pipe(res);
        child.on('error', () => res.destroy());
        res.on('close', () => child.kill());
      });
    },
  };
}
