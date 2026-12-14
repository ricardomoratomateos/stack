import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { StackState } from '@core/webview/types';
import type { UsageSnapshot } from '@core/usage/types';

/** One repository's slice of stackd's snapshot (see src/daemon/StackDaemon.ts). */
export interface RepoSnapshot {
  repoRoot: string;
  state: StackState;
}

export interface Snapshot {
  seq: number;
  /** stackd's package.json version; absent from a stackd older than the field. */
  version?: string;
  pid?: number;
  tmux: { socket?: string };
  repos: RepoSnapshot[];
  /** Plan limits and tokens per task; absent from a stackd older than the Usage tab. */
  usage?: UsageSnapshot;
}

export interface Latest {
  running: boolean;
  socket: string;
  snapshot: Snapshot | null;
}

export interface StackdApi {
  latest(): Promise<Latest>;
  command<T = unknown>(name: string, body?: Record<string, unknown>): Promise<T>;
  onStatus(cb: (running: boolean, socket: string) => void): Promise<UnlistenFn>;
  onState(cb: (snapshot: Snapshot) => void): Promise<UnlistenFn>;
}

export const stackd: StackdApi = {
  latest: () => invoke('stackd_latest'),
  command: (name, body) => invoke('stackd_command', { name, body: body ?? {} }),
  onStatus: (cb) => listen<{ running: boolean; socket: string }>('stackd://status', (e) => cb(e.payload.running, e.payload.socket)),
  onState: (cb) => listen<Snapshot>('stackd://state', (e) => cb(e.payload)),
};
