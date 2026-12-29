import type { Candle, MarketMeta } from '../types.js';
import { isIndianSymbol, IndianMarketProvider } from './indian.js';
import { isUsIndexSymbol, YahooProvider } from './yahoo.js';

export interface MarketProvider {
  readonly name?: string;
  getMeta?(symbol: string): MarketMeta;
  getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]>;
  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void;
}

export class FallbackMarketProvider implements MarketProvider {
  readonly name = 'FallbackMarketProvider';

  constructor(private readonly providers: MarketProvider[]) {}

  getMeta(): MarketMeta {
    return { kind: 'CRYPTO', source: 'Binance / Coinbase', delayed: false, currency: 'USD' };
  }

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

export class RoutedMarketProvider implements MarketProvider {
  readonly name = 'RoutedMarketProvider';

  constructor(
    private readonly cryptoProvider: MarketProvider,
    private readonly indianProvider: IndianMarketProvider,
    private readonly yahooProvider: YahooProvider,
  ) {}

  private pick(symbol: string): MarketProvider {
    if (isIndianSymbol(symbol)) return this.indianProvider;
    if (isUsIndexSymbol(symbol)) return this.yahooProvider;
    return this.cryptoProvider;
  }

  getMeta(symbol: string): MarketMeta {
    const target = this.pick(symbol);
    return (
      target.getMeta?.(symbol) ?? {
        kind: 'CRYPTO',
        source: target.name ?? 'MarketProvider',
        delayed: false,
        currency: 'USD',
      }
    );
  }

  getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    return this.pick(symbol).getHistory(symbol, interval, limit);
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void {
    return this.pick(symbol).subscribe(symbol, interval, onCandle);
  }
}
