import type { Candle } from '../types.js';

export interface MarketProvider {
  getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]>;
  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void;
}


// import type { Candle } from '../types.js';

// export interface MarketProvider {
//   getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]>;
//   subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void;
// }

// export class FallbackMarketProvider implements MarketProvider {
//   constructor(private readonly providers: MarketProvider[]) {}

//   async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
//     let lastError: unknown;
//     for (const provider of this.providers) {
//       try {
//         const candles = await provider.getHistory(symbol, interval, limit);
//         if (candles.length > 0) return candles;
//       } catch (err) {
//         lastError = err;
//       }
//     }
//     throw lastError ?? new Error('All market providers failed');
//   }

//   subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void {
//     const cleanups = this.providers.map((p) => p.subscribe(symbol, interval, onCandle));
//     return () => cleanups.forEach((fn) => fn());
//   }
// }