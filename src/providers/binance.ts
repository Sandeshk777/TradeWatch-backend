import WebSocket from 'ws';
import type { Candle } from '../types.js';
import type { MarketProvider } from './provider.js';

const REST_HOSTS = [
  'https://data-api.binance.vision',
  'https://data.binance.com',
  'https://api.binance.us',
];

const WS_HOSTS = [
  'wss://data-stream.binance.vision:443',
  'wss://stream.binance.com:9443',
];

export class BinanceProvider implements MarketProvider {
  readonly name = 'BinanceProvider';

  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    const qs = `symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${encodeURIComponent(limit)}`;
    let lastStatus = 502;
    let lastBody = '';

    for (const host of REST_HOSTS) {
      const res = await fetch(`${host}/api/v3/klines?${qs}`, {
        headers: { Accept: 'application/json' },
      });

      if (res.ok) {
        const rows = (await res.json()) as any[][];
        return rows.map((r) => ({
          timestamp: r[0],
          open: +r[1],
          high: +r[2],
          low: +r[3],
          close: +r[4],
          volume: +r[5],
        }));
      }

      lastStatus = res.status;
      lastBody = await res.text();
      console.error('Binance klines host failed', {
        host,
        symbol,
        interval,
        status: lastStatus,
        body: lastBody,
      });

      if (res.status !== 451 && res.status !== 403) break;
    }

    throw new Error(`Binance error ${lastStatus}`);
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void) {
    const stream = `${symbol.toLowerCase()}@kline_${interval}`;
    let closed = false;
    let hostIndex = 0;
    let activeWs: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const host = WS_HOSTS[hostIndex];
      const ws = new WebSocket(`${host}/ws/${stream}`);
      activeWs = ws;

      ws.on('message', (raw) => {
        try {
          const payload = JSON.parse(raw.toString());
          const k = payload?.k;
          if (!k) return;
          onCandle({
            timestamp: k.t,
            open: +k.o,
            high: +k.h,
            low: +k.l,
            close: +k.c,
            volume: +k.v,
          });
        } catch (err) {
          console.error('provider ws parse error', host, err);
        }
      });

      ws.on('error', (e) => {
        console.error('provider ws error', host, e.message);
      });

      ws.on('close', (code) => {
        if (closed) return;
        if (code === 1008 || hostIndex === 0) {
          hostIndex = (hostIndex + 1) % WS_HOSTS.length;
        }
        reconnectTimer = setTimeout(connect, 2000);
      });
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      activeWs?.close();
    };
  }
}
