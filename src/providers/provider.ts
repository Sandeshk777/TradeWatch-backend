import type { Candle } from '../types.js';

export interface MarketProvider {
  readonly name?: string;
  getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]>;
  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void;
}

export class FallbackMarketProvider implements MarketProvider {
  readonly name = 'FallbackMarketProvider';

  constructor(private readonly providers: MarketProvider[]) {}

  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    let lastError: unknown;

    for (const provider of this.providers) {
      const providerName = provider.name ?? provider.constructor.name;
      try {
        const candles = await provider.getHistory(symbol, interval, limit);
        if (candles.length > 0) {
          console.log(`[candles] ${providerName} succeeded`, {
            symbol,
            interval,
            count: candles.length,
          });
          return candles;
        }
        console.warn(`[candles] ${providerName} returned empty`, { symbol, interval });
      } catch (err) {
        lastError = err;
        console.warn(`[candles] ${providerName} failed`, {
          symbol,
          interval,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    throw lastError ?? new Error('All market providers failed');
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void {
    const primary = this.providers[0];
    if (!primary) return () => {};
    return primary.subscribe(symbol, interval, onCandle);
  }
}
