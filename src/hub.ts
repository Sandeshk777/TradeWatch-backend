import type WebSocket from 'ws';
import type { MarketProvider } from './providers/provider.js';

interface Channel {
  clients: Set<WebSocket>;
  unsubscribe: () => void;
}

export class Hub {
  private channels = new Map<string, Channel>();
  private memberships = new Map<WebSocket, Set<string>>();

  constructor(private provider: MarketProvider) {}

  subscribe(client: WebSocket, symbol: string, interval: string) {
    const key = `${symbol}:${interval}`;
    let ch = this.channels.get(key);

    if (!ch) {
      const clients = new Set<WebSocket>();
      const unsubscribe = this.provider.subscribe(symbol, interval, (candle) => {
        const msg = JSON.stringify({ type: 'candle', symbol, interval, candle });
        clients.forEach((c) => c.readyState === 1 && c.send(msg));
      });
      ch = { clients, unsubscribe };
      this.channels.set(key, ch);
    }

    ch.clients.add(client);
    if (!this.memberships.has(client)) this.memberships.set(client, new Set());
    this.memberships.get(client)!.add(key);
  }

  unsubscribeAll(client: WebSocket) {
    for (const key of this.memberships.get(client) ?? []) {
      const ch = this.channels.get(key);
      if (!ch) continue;
      ch.clients.delete(client);
      if (ch.clients.size === 0) {
        ch.unsubscribe();
        this.channels.delete(key);
      }
    }
    this.memberships.delete(client);
  }
}