// import WebSocket from 'ws';
// import type { Candle } from '../types.js';
// import type { MarketProvider } from './provider.js';

// export class BinanceProvider implements MarketProvider {
//   async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
//     const res = await fetch(
//       // `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
//       `https://data.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
//     );
//     if (!res.ok) throw new Error(`Binance error ${res.status}`);
//     const rows = (await res.json()) as any[][];
//     return rows.map((r) => ({
//       timestamp: r[0],
//       open: +r[1],
//       high: +r[2],
//       low: +r[3],
//       close: +r[4],
//       volume: +r[5],
//     }));
//   }

//   subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void) {
//     const ws = new WebSocket(
//       `wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${interval}`,
//     );
//     ws.on('message', (raw) => {
//       const k = JSON.parse(raw.toString()).k;
//       onCandle({
//         timestamp: k.t,
//         open: +k.o,
//         high: +k.h,
//         low: +k.l,
//         close: +k.c,
//         volume: +k.v,
//       });
//     });
//     ws.on('error', (e) => console.error('provider ws error', e.message));
//     return () => ws.close();
//   }
// }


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
      if (res.status !== 451 && res.status !== 403) break;
    }

    console.error('Binance klines failed', { symbol, interval, lastStatus, lastBody });
    throw new Error(`Binance error ${lastStatus}`);
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void) {
    const stream = `${symbol.toLowerCase()}@kline_${interval}`;
    let closed = false;
    let hostIndex = 0;
    let activeWs: WebSocket | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(`${WS_HOSTS[hostIndex]}/ws/${stream}`);
      activeWs = ws;

      ws.on('message', (raw) => {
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
      });

      ws.on('error', (e) => {
        console.error('provider ws error', WS_HOSTS[hostIndex], e.message);
      });

      ws.on('close', (code) => {
        if (closed) return;
        if (code === 1008 || hostIndex === 0) {
          hostIndex = (hostIndex + 1) % WS_HOSTS.length;
        }
        setTimeout(connect, 2000);
      });
    };

    connect();
    return () => {
      closed = true;
      activeWs?.close();
    };
  }
}