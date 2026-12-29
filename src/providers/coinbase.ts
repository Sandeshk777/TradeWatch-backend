import WebSocket from 'ws';
import type { Candle } from '../types.js';
import type { MarketProvider } from './provider.js';

const COINBASE_REST_BASE = 'https://api.exchange.coinbase.com';
const COINBASE_WS_URL = 'wss://ws-feed.exchange.coinbase.com';

const GRANULARITY_MAP: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 900,
  '1h': 3600,
  '4h': 21600,
  '6h': 21600,
  '1d': 86400,
  d: 86400,
  '1w': 86400,
  w: 86400,
};

function toCoinbaseProduct(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes('-')) return upper;
  if (upper.endsWith('USDT')) return `${upper.slice(0, -4)}-USD`;
  if (upper.endsWith('USD')) return `${upper.slice(0, -3)}-USD`;
  return upper;
}

function toGranularity(interval: string): number {
  const key = interval.trim();
  return GRANULARITY_MAP[key] ?? GRANULARITY_MAP[key.toLowerCase()] ?? 60;
}

export class CoinbaseProvider implements MarketProvider {
  readonly name = 'CoinbaseProvider';

  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    const product = toCoinbaseProduct(symbol);
    const granularity = toGranularity(interval);
    const url = `${COINBASE_REST_BASE}/products/${encodeURIComponent(product)}/candles?granularity=${granularity}`;

    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TradeWatch/1.0',
      },
    });

    if (!res.ok) {
      const body = await res.text();
      console.error('Coinbase candles failed', {
        product,
        granularity,
        status: res.status,
        body,
      });
      throw new Error(`Coinbase error ${res.status}`);
    }

    const rows = (await res.json()) as number[][];
    if (!Array.isArray(rows)) return [];

    // Coinbase returns newest-first: [timeSec, low, high, open, close, volume]
    return rows
      .map((r) => ({
        timestamp: Number(r[0]) * 1000,
        low: Number(r[1]),
        high: Number(r[2]),
        open: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }))
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-limit);
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void) {
    const product = toCoinbaseProduct(symbol);
    const granularityMs = toGranularity(interval) * 1000;
    let closed = false;
    let activeWs: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let currentCandle: Candle | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(COINBASE_WS_URL);
      activeWs = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            product_ids: [product],
            channels: ['ticker'],
          }),
        );
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type !== 'ticker' || !msg.price) return;

          const price = Number(msg.price);
          const size = Number(msg.last_size ?? 0);
          const eventMs = msg.time ? Date.parse(msg.time) : Date.now();
          const bucketTs = Math.floor(eventMs / granularityMs) * granularityMs;

          if (!currentCandle || currentCandle.timestamp !== bucketTs) {
            currentCandle = {
              timestamp: bucketTs,
              open: price,
              high: price,
              low: price,
              close: price,
              volume: size,
            };
          } else {
            currentCandle = {
              ...currentCandle,
              high: Math.max(currentCandle.high, price),
              low: Math.min(currentCandle.low, price),
              close: price,
              volume: currentCandle.volume + size,
            };
          }

          onCandle(currentCandle);
        } catch (err) {
          console.error('coinbase ws parse error', err);
        }
      });

      ws.on('error', (e) => {
        console.error('coinbase ws error', e.message);
      });

      ws.on('close', () => {
        if (closed) return;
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
