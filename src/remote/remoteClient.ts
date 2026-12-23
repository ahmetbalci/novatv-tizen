import { isTizenRuntime } from '../services/urlParser';
import {
  REMOTE_PORT,
  type AppCommand,
  type PhoneMessage,
  type PlayerCommand,
  type RemoteKey,
  type RemotePlayback,
  type TvMessage,
} from './protocol';

const STORAGE_KEY = 'novatv_remote_v1';
const RETRY_MS = 3000;
const PROBE_TIMEOUT_MS = 1200;
const SCAN_PARALLEL = 32;
const SCAN_INTERVAL_MS = 60000;
const PING_MS = 5000;
const SILENCE_LIMIT_MS = 15000;
const STATE_INTERVAL_MS = 500;
const MAX_CODE_ATTEMPTS = 5;

export type RemoteStatus = 'off' | 'searching' | 'unpaired' | 'paired';

interface StoredRemote {
  enabled: boolean;
  tvId: string;
  tokens: string[];
  lastHost: string;
  manualHost: string;
}

export interface RemoteSnapshot {
  status: RemoteStatus;
  code: string;
  manualHost: string;
  hasPairedPhone: boolean;
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

function randomCode(): string {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
}

function loadStored(): StoredRemote {
  const fresh: StoredRemote = {
    enabled: false,
    tvId: randomHex(16),
    tokens: [],
    lastHost: '',
    manualHost: '',
  };
  try {
    return { ...fresh, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
  } catch {
    return fresh;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Own address on the home network. Only the TV can tell, a browser hides it. */
function ownIp(): string {
  try {
    const network = (window.webapis as { network?: { getIp(): string } } | undefined)?.network;
    return network?.getIp() || '';
  } catch {
    return '';
  }
}

/**
 * True when something answers on the remote port. Plain HTTP on purpose: the browser slows down
 * WebSocket attempts more and more after failures, which would make searching unusable.
 */
async function probe(host: string): Promise<boolean> {
  const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => abort?.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`http://${host}:${REMOTE_PORT}/`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: abort ? abort.signal : undefined,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Works in the player as well as in the menus, exactly like the TV's own remote */
function pressKey(key: RemoteKey): void {
  const [name, keyCode] = {
    UP: ['ArrowUp', 38],
    DOWN: ['ArrowDown', 40],
    LEFT: ['ArrowLeft', 37],
    RIGHT: ['ArrowRight', 39],
    ENTER: ['Enter', 13],
    BACK: ['Escape', 27],
  }[key] as [string, number];
  const target = document.activeElement || document.body;
  const event = new KeyboardEvent('keydown', {
    key: name,
    keyCode,
    bubbles: true,
    cancelable: true,
  } as KeyboardEventInit);
  const handled = !target.dispatchEvent(event);
  // The browser only turns real key presses into clicks
  if (key === 'ENTER' && !handled && target instanceof HTMLButtonElement) target.click();
}

/**
 * Connects this TV to the NovaTV phone app. A TV app cannot accept connections, so the phone
 * waits for one and the TV looks for the phone. Nothing is searched until the user turns it on.
 */
class RemoteClient {
  private stored = loadStored();
  private socket: WebSocket | null = null;
  private authed = false;
  private running = false;
  private code = randomCode();
  private codeAttempts = 0;
  private pairingOpen = false;
  private lastScan = 0;
  private lastHeard = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private stateSentAt = 0;
  private ready = false;
  private playing: RemotePlayback | null = null;
  private listeners = new Set<() => void>();
  private snapshot: RemoteSnapshot = this.makeSnapshot();

  onCommand: ((command: AppCommand) => void) | null = null;
  onPlayerCommand: ((command: PlayerCommand) => void) | null = null;

  start(): void {
    if (this.stored.enabled) void this.run();
  }

  setEnabled(enabled: boolean): void {
    this.stored.enabled = enabled;
    this.save();
    if (enabled) {
      void this.run();
    } else {
      this.socket?.close();
    }
    this.changed();
  }

  setManualHost(host: string): void {
    this.stored.manualHost = host.trim();
    this.save();
    this.changed();
  }

  /** The code is only accepted while it is visible on the TV */
  setPairingOpen(open: boolean): void {
    this.pairingOpen = open;
    if (open) this.renewCode();
  }

  forgetPhones(): void {
    this.stored.tokens = [];
    this.save();
    this.socket?.close();
    this.changed();
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    this.scheduleState();
  }

  setPlaying(playing: RemotePlayback | null): void {
    this.playing = playing;
    this.scheduleState();
  }

  send(message: TvMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): RemoteSnapshot => this.snapshot;

  private makeSnapshot(): RemoteSnapshot {
    return {
      status: !this.stored.enabled
        ? 'off'
        : !this.socket
          ? 'searching'
          : this.authed
            ? 'paired'
            : 'unpaired',
      code: this.code,
      manualHost: this.stored.manualHost,
      hasPairedPhone: this.stored.tokens.length > 0,
    };
  }

  private changed(): void {
    this.snapshot = this.makeSnapshot();
    this.listeners.forEach((listener) => listener());
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.stored));
    } catch {
      // The remote still works until the app is closed
    }
  }

  private renewCode(): void {
    this.code = randomCode();
    this.codeAttempts = 0;
    this.changed();
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.lastScan = 0;
    while (this.stored.enabled) {
      if (!this.socket && !document.hidden) {
        const host = await this.findPhone();
        if (host && this.stored.enabled) await this.connect(host);
      }
      await sleep(RETRY_MS);
    }
    this.running = false;
  }

  private async findPhone(): Promise<string> {
    const known = [...new Set([this.stored.manualHost, this.stored.lastHost])].filter(Boolean);
    for (const host of known) {
      if (await probe(host)) return host;
    }
    if (Date.now() - this.lastScan < SCAN_INTERVAL_MS) return '';
    this.lastScan = Date.now();
    const ip = ownIp();
    // Only private home addresses are searched
    if (!/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(ip)) return '';
    const prefix = ip.slice(0, ip.lastIndexOf('.') + 1);
    const hosts = Array.from({ length: 254 }, (_, i) => `${prefix}${i + 1}`).filter((h) => h !== ip);
    let found = '';
    const worker = async () => {
      while (hosts.length > 0 && !found && this.stored.enabled) {
        const host = hosts.shift()!;
        if (await probe(host)) found = found || host;
      }
    };
    await Promise.all(Array.from({ length: SCAN_PARALLEL }, worker));
    return found;
  }

  private connect(host: string): Promise<void> {
    return new Promise((resolve) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(`ws://${host}:${REMOTE_PORT}/tv`);
      } catch {
        resolve();
        return;
      }
      const timeout = setTimeout(() => socket.close(), 8000);
      socket.onopen = () => {
        clearTimeout(timeout);
        this.socket = socket;
        this.authed = false;
        this.lastHeard = Date.now();
        this.stored.lastHost = host;
        this.save();
        this.sayHello();
        this.pingTimer = setInterval(() => {
          if (Date.now() - this.lastHeard > SILENCE_LIMIT_MS) socket.close();
          else this.send({ t: 'ping' });
        }, PING_MS);
        this.changed();
        resolve();
      };
      socket.onmessage = (event) => {
        this.lastHeard = Date.now();
        try {
          this.handle(JSON.parse(String(event.data)) as PhoneMessage);
        } catch (err) {
          console.warn('Kumanda mesajı işlenemedi', err);
        }
      };
      socket.onclose = () => {
        clearTimeout(timeout);
        if (this.socket === socket) {
          this.socket = null;
          this.authed = false;
          if (this.pingTimer) clearInterval(this.pingTimer);
          this.changed();
        }
        resolve();
      };
    });
  }

  private sayHello(): void {
    this.send({
      t: 'hello',
      v: 1,
      tvId: this.stored.tvId,
      name: isTizenRuntime() ? 'Samsung TV' : 'Bilgisayar',
    });
  }

  private accept(): void {
    this.authed = true;
    this.changed();
    this.sendState();
  }

  private handle(message: PhoneMessage): void {
    switch (message.t) {
      case 'pong':
        return;
      case 'sync':
        // The phone screen was (re)opened and has to identify itself again
        this.authed = false;
        this.changed();
        this.sayHello();
        return;
      case 'auth': {
        const ok = this.stored.tokens.includes(String(message.token));
        this.send({ t: 'auth', ok });
        if (ok) this.accept();
        return;
      }
      case 'pair':
        this.pair(String(message.code));
        return;
      default:
        break;
    }
    if (!this.authed) return;
    if (message.t === 'key') pressKey(message.k);
    else if (message.t === 'player') this.onPlayerCommand?.(message);
    else this.onCommand?.(message);
  }

  private pair(code: string): void {
    if (!this.pairingOpen) {
      this.send({ t: 'pairFail', reason: 'closed' });
      return;
    }
    if (code !== this.code) {
      this.codeAttempts++;
      if (this.codeAttempts >= MAX_CODE_ATTEMPTS) this.renewCode();
      this.send({ t: 'pairFail', reason: 'code' });
      return;
    }
    const token = randomHex(24);
    this.stored.tokens.push(token);
    this.save();
    this.send({ t: 'paired', token });
    this.renewCode();
    this.accept();
  }

  /** Playback time changes several times a second; the phone needs far fewer updates */
  private scheduleState(): void {
    if (this.stateTimer || !this.authed) return;
    const wait = Math.max(0, this.stateSentAt + STATE_INTERVAL_MS - Date.now());
    this.stateTimer = setTimeout(() => this.sendState(), wait);
  }

  private sendState(): void {
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    if (!this.authed) return;
    this.stateSentAt = Date.now();
    this.send({ t: 'state', ready: this.ready, playing: this.playing });
  }
}

export const remoteClient = new RemoteClient();
