import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ExternalIds, MediaType, StreamingAlert, WatchProviderOffer } from '../../src/shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const ALERTS_FILE = path.resolve(DATA_DIR, 'streaming-alerts.json');
const MAX_ALERTS = 200;

interface StoredAlertsPayload {
  version: 1;
  updatedAt: string;
  alerts: StreamingAlert[];
}

class StreamingAlertsStore {
  private alerts = new Map<string, StreamingAlert>();

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(ALERTS_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf8')) as StoredAlertsPayload;
      if (Array.isArray(raw.alerts)) {
        for (const item of raw.alerts) {
          if (item && typeof item.id === 'string' && typeof item.mediaId === 'string') {
            this.alerts.set(item.id, item);
          }
        }
      }
    } catch {
      // start fresh if corrupted
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload: StoredAlertsPayload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        alerts: Array.from(this.alerts.values()),
      };
      const tmp = `${ALERTS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, ALERTS_FILE);
    } catch {
      // non-fatal
    }
  }

  listAlerts(): StreamingAlert[] {
    return Array.from(this.alerts.values()).sort((a, b) => {
      if (a.status !== b.status) return a.status === 'available' ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }

  getWatchingAlerts(): StreamingAlert[] {
    return Array.from(this.alerts.values()).filter((a) => a.status === 'watching');
  }

  findByMediaId(mediaId: string): StreamingAlert | undefined {
    for (const a of this.alerts.values()) {
      if (a.mediaId === mediaId) return a;
    }
    return undefined;
  }

  addAlert(input: {
    mediaId: string;
    title: string;
    mediaType: MediaType;
    posterUrl?: string;
    year?: number;
    externalIds?: ExternalIds;
    region?: string;
  }): StreamingAlert {
    const existing = this.findByMediaId(input.mediaId);
    if (existing) {
      return existing;
    }

    if (this.alerts.size >= MAX_ALERTS) {
      const oldest = Array.from(this.alerts.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (oldest) this.alerts.delete(oldest.id);
    }

    const alert: StreamingAlert = {
      id: `alert_${crypto.randomBytes(6).toString('hex')}`,
      mediaId: input.mediaId.slice(0, 180),
      title: input.title.trim().slice(0, 180),
      mediaType: input.mediaType,
      posterUrl: input.posterUrl?.slice(0, 500),
      year: input.year,
      externalIds: input.externalIds || {},
      region: (input.region || 'BR').toUpperCase().slice(0, 6),
      createdAt: new Date().toISOString(),
      status: 'watching',
    };

    this.alerts.set(alert.id, alert);
    this.persist();
    return alert;
  }

  removeAlert(idOrMediaId: string): boolean {
    if (this.alerts.delete(idOrMediaId)) {
      this.persist();
      return true;
    }
    const byMedia = this.findByMediaId(idOrMediaId);
    if (byMedia && this.alerts.delete(byMedia.id)) {
      this.persist();
      return true;
    }
    return false;
  }

  markAvailable(id: string, matchedProviders: WatchProviderOffer[]): StreamingAlert | null {
    const existing = this.alerts.get(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: StreamingAlert = {
      ...existing,
      status: 'available',
      lastCheckedAt: now,
      notifiedAt: existing.notifiedAt || now,
      matchedProviders,
    };
    this.alerts.set(id, updated);
    this.persist();
    return updated;
  }

  touchChecked(id: string): void {
    const existing = this.alerts.get(id);
    if (!existing) return;
    existing.lastCheckedAt = new Date().toISOString();
    this.alerts.set(id, existing);
    this.persist();
  }
}

export const alertsStore = new StreamingAlertsStore();
