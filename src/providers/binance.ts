import WebSocket from 'ws';
import type { Candle } from '../types.js';
import type { MarketProvider } from './provider.js';

export class BinanceProvider implements MarketProvider {
  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    const res = await fetch(
      `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
    );
    if (!res.ok) throw new Error(`Binance error ${res.status}`);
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

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void) {
    const ws = new WebSocket(
      `wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${interval}`,
    );
    ws.on('message', (raw) => {
      const k = JSON.parse(raw.toString()).k;
      onCandle({
        timestamp: k.t,
        open: +k.o,
        high: +k.h,
        low: +k.l,
        close: +k.c,
        volume: +k.v,
      });
    });
    ws.on('error', (e) => console.error('provider ws error', e.message));
    return () => ws.close();
  }
}