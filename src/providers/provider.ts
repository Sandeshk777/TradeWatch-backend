import type { Candle } from '../types.js';

export interface MarketProvider {
  getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]>;
  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void;
}