import { EventEmitter } from 'node:events';

const CHANGES_URI = 'https://replicate.npmjs.com/registry/';
const REGISTRY_URI = 'https://registry.npmjs.org/';

namespace NPMUpdates {
  export interface Options {
    lastSeq?: string | number;
    limit?: number;
    timeBetween?: number;
    infoTimeout?: number;
    autoStart?: boolean;
    changesUri?: string;
    registryUri?: string;
    fetch?: typeof globalThis.fetch;
  }

  export interface Change {
    seq: string | number;
    id: string;
    changes: Array<{ rev: string }>;
    deleted?: boolean;
  }

  export interface PackageVersion {
    name: string;
    version: string;
    [key: string]: unknown;
  }

  export interface PackageDocument {
    'dist-tags'?: { latest?: string; [tag: string]: string | undefined };
    versions?: Record<string, PackageVersion>;
    [key: string]: unknown;
  }
}

interface ChangesResponse {
  results?: NPMUpdates.Change[];
  last_seq?: string | number;
}

interface RegistryRootResponse {
  update_seq?: string | number;
}

/**
 * Emits update events from the npm registry.
 */
class NPMUpdates extends EventEmitter {
  static NPMUpdates = NPMUpdates;
  static default = NPMUpdates;

  public options: Required<Omit<NPMUpdates.Options, 'lastSeq'>> & {
    lastSeq?: string | number;
  };
  public lastSeq?: string | number;
  public paused = true;

  private _gettingInfo = new Map<string, NodeJS.Timeout | null>();
  private _retryTimers = new Set<NodeJS.Timeout>();
  private _pollTimer: NodeJS.Timeout | null = null;
  private _abortController: AbortController | null = null;

  constructor(options: NPMUpdates.Options = {}) {
    super();

    this.options = {
      limit: 1000,
      timeBetween: 5000,
      infoTimeout: 10000,
      autoStart: true,
      changesUri: CHANGES_URI,
      registryUri: REGISTRY_URI,
      fetch: globalThis.fetch,
      ...options,
    };

    this.lastSeq = this.options.lastSeq;

    if (this.options.autoStart) {
      this.start();
    }
  }

  /**
   * Starts polling the registry for updates.
   */
  start(): void {
    if (!this.paused) return;
    this.paused = false;
    void this.poll();
  }

  /**
   * Stops polling the registry and cancels pending requests and timers.
   */
  stop(): void {
    this.paused = true;
    this._abortController?.abort();
    this._abortController = null;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    for (const timer of this._retryTimers) {
      clearTimeout(timer);
    }
    this._retryTimers.clear();
    for (const timer of this._gettingInfo.values()) {
      if (timer) clearTimeout(timer);
    }
    this._gettingInfo.clear();
  }

  /**
   * Polls the `_changes` endpoint once and schedules the next poll.
   */
  async poll(): Promise<void> {
    const controller = new AbortController();
    this._abortController = controller;

    try {
      if (this.lastSeq == null) {
        const rootRes = await this.options.fetch(this.options.changesUri, {
          signal: controller.signal,
        });
        if (!rootRes.ok) {
          throw new Error(`Status Code: ${rootRes.status}`);
        }
        const root = (await rootRes.json()) as RegistryRootResponse;
        this.lastSeq = root.update_seq ?? 0;
      }

      const url = `${this.options.changesUri}_changes?since=${encodeURIComponent(
        String(this.lastSeq),
      )}&limit=${this.options.limit}`;
      const res = await this.options.fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Status Code: ${res.status}`);
      }

      const data = (await res.json()) as ChangesResponse;
      if (data.last_seq != null) {
        this.lastSeq = data.last_seq;
      }

      for (const change of data.results || []) {
        if (!change.seq || !change.id || !change.changes) continue;
        this.lastSeq = change.seq;

        if (this._gettingInfo.has(change.id)) continue;

        this.emit('change', change);

        if (change.deleted) {
          this.emit('delete', change.id);
          continue;
        }

        void this.getInfo(change.id);
      }
    } catch (err) {
      if (!this.paused) {
        this.emit('error', err);
      }
    } finally {
      if (this._abortController === controller) {
        this._abortController = null;
      }
      if (!this.paused) {
        this._pollTimer = setTimeout(() => {
          this._pollTimer = null;
          void this.poll();
        }, this.options.timeBetween);
      }
    }
  }

  /**
   * Fetches package metadata from the registry and emits `new`, `update`, and `publish`.
   */
  async getInfo(name: string, attempt = 1): Promise<void> {
    if (attempt > 3) return;

    const existing = this._gettingInfo.get(name);
    if (existing) clearTimeout(existing);
    this._gettingInfo.set(name, null);

    let json: NPMUpdates.PackageDocument;
    try {
      const res = await this.options.fetch(
        `${this.options.registryUri}${encodeURIComponent(name)}`,
      );
      if (!res.ok) {
        this.emit('error', new Error(`Status Code: ${res.status}`));
        return;
      }
      json = (await res.json()) as NPMUpdates.PackageDocument;
    } catch (err) {
      this.emit('error', err);
      return;
    } finally {
      if (!this.paused) {
        const timer = setTimeout(() => {
          this._gettingInfo.delete(name);
        }, this.options.infoTimeout);
        this._gettingInfo.set(name, timer);
      }
    }

    const latest = json['dist-tags']?.latest;
    if (!latest || !json.versions?.[latest]) {
      if (!this.paused) {
        const timer = setTimeout(() => {
          this._retryTimers.delete(timer);
          void this.getInfo(name, attempt + 1);
        }, this.options.infoTimeout);
        this._retryTimers.add(timer);
      }
      return;
    }

    const info = json.versions[latest];
    if (Object.keys(json.versions).length === 1) {
      this.emit('new', info);
    } else {
      this.emit('update', info);
    }
    this.emit('publish', info);
  }
}

// Statically recognizable exports for Node.js cjs-module-lexer (ESM named import support)
module.exports = NPMUpdates;
module.exports.default = NPMUpdates;
module.exports.NPMUpdates = NPMUpdates;

export = NPMUpdates;
