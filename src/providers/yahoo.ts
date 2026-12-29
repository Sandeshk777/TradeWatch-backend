import type { Candle, MarketMeta } from '../types.js';
import type { MarketProvider } from './provider.js';

const YAHOO_HOSTS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];

const US_INDEX_ALIASES: Record<string, string> = {
  SPX: '^GSPC',
  '^GSPC': '^GSPC',
  IXIC: '^IXIC',
  '^IXIC': '^IXIC',
  DJI: '^DJI',
  '^DJI': '^DJI',
  RUT: '^RUT',
  '^RUT': '^RUT',
};

const US_ETF_SYMBOLS = new Set(['SPY', 'QQQ', 'DIA', 'IWM']);

export function resolveUsYahooSymbol(rawSymbol: string): {
  ticker: string;
  kind: 'INDEX' | 'ETF';
} | null {
  const upper = rawSymbol.trim().toUpperCase();
  if (!upper) return null;

  if (US_INDEX_ALIASES[upper]) {
    return { ticker: US_INDEX_ALIASES[upper], kind: 'INDEX' };
  }
  if (US_ETF_SYMBOLS.has(upper)) {
    return { ticker: upper, kind: 'ETF' };
  }
  // Route any non-Indian ^-prefixed index to YahooProvider
  if (upper.startsWith('^') && !['^NSEI', '^NSEBANK', '^BSESN'].includes(upper)) {
    return { ticker: upper, kind: 'INDEX' };
  }
  return null;
}

export function isUsIndexSymbol(symbol: string): boolean {
  return resolveUsYahooSymbol(symbol) !== null;
}

export function mapYahooInterval(interval: string): {
  yhInterval: string;
  range: string;
  aggregate4h: boolean;
} {
  const key = interval.trim().toLowerCase();
  switch (key) {
    case '1m':
      return { yhInterval: '1m', range: '5d', aggregate4h: false };
    case '5m':
      return { yhInterval: '5m', range: '1mo', aggregate4h: false };
    case '15m':
      return { yhInterval: '15m', range: '1mo', aggregate4h: false };
    case '30m':
      return { yhInterval: '30m', range: '1mo', aggregate4h: false };
    case '1h':
      return { yhInterval: '60m', range: '3mo', aggregate4h: false };
    case '4h':
      return { yhInterval: '60m', range: '6mo', aggregate4h: true };
    case '1w':
    case 'w':
      return { yhInterval: '1wk', range: '5y', aggregate4h: false };
    case '1d':
    case 'd':
    default:
      return { yhInterval: '1d', range: '2y', aggregate4h: false };
  }
}

export function aggregateCandles(candles: Candle[], bucketMs: number): Candle[] {
  if (candles.length === 0) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const key = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...c, timestamp: key });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export async function fetchYahooChartCandles(
  ticker: string,
  interval: string,
  limit: number,
): Promise<Candle[]> {
  const { yhInterval, range, aggregate4h } = mapYahooInterval(interval);
  let lastStatus = 502;
  let lastBody = '';

  for (const host of YAHOO_HOSTS) {
    const url = `${host}/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=${yhInterval}&includePrePost=false`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; TradeWatch/1.0)',
      },
    });

    if (!res.ok) {
      lastStatus = res.status;
      lastBody = await res.text();
      console.warn('[yahoo] Host failed', {
        host,
        ticker,
        yhInterval,
        status: lastStatus,
        body: lastBody.slice(0, 300),
      });
      continue;
    }

    const json = (await res.json()) as any;
    const result = json?.chart?.result?.[0];
    const timestamps: number[] = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0] ?? {};
    const opens: Array<number | null> = quote.open ?? [];
    const highs: Array<number | null> = quote.high ?? [];
    const lows: Array<number | null> = quote.low ?? [];
    const closes: Array<number | null> = quote.close ?? [];
    const volumes: Array<number | null> = quote.volume ?? [];

    const byTs = new Map<number, Candle>();
    for (let i = 0; i < timestamps.length; i++) {
      const tsSec = timestamps[i];
      const closeVal = closes[i];
      if (tsSec == null || closeVal == null || Number.isNaN(Number(closeVal))) {
        continue;
      }
      const close = Number(closeVal);
      const open = opens[i] != null && !Number.isNaN(Number(opens[i])) ? Number(opens[i]) : close;
      const high =
        highs[i] != null && !Number.isNaN(Number(highs[i]))
          ? Number(highs[i])
          : Math.max(open, close);
      const low =
        lows[i] != null && !Number.isNaN(Number(lows[i]))
          ? Number(lows[i])
          : Math.min(open, close);
      const volume =
        volumes[i] != null && !Number.isNaN(Number(volumes[i])) ? Number(volumes[i]) : 0;

      const tsMs = tsSec < 1e12 ? tsSec * 1000 : tsSec;
      byTs.set(tsMs, { timestamp: tsMs, open, high, low, close, volume });
    }

    let candles = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
    if (aggregate4h) {
      candles = aggregateCandles(candles, 4 * 3_600_000);
    }
    return candles.slice(-limit);
  }

  throw new Error(`Yahoo Finance error ${lastStatus}: ${lastBody.slice(0, 120)}`);
}

interface CacheEntry {
  candles: Candle[];
  expiresAt: number;
}

export class YahooProvider implements MarketProvider {
  readonly name = 'YahooProvider';
  private cache = new Map<string, CacheEntry>();

  getMeta(symbol: string): MarketMeta {
    const info = resolveUsYahooSymbol(symbol);
    return {
      kind: info?.kind ?? 'INDEX',
      source: 'US · Yahoo Finance',
      delayed: true,
      currency: 'USD',
    };
  }

  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    const info = resolveUsYahooSymbol(symbol);
    if (!info) {
      throw new Error(`Unsupported US Yahoo symbol: ${symbol}`);
    }

    const cacheKey = `${info.ticker}:${interval}:${limit}`;
    const cached = this.cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.candles;
    }

    try {
      const candles = await fetchYahooChartCandles(info.ticker, interval, limit);
      const isIntraday = ['1m', '5m', '15m', '30m', '1h', '4h'].includes(
        interval.trim().toLowerCase(),
      );
      const ttlMs = isIntraday ? 60_000 : 5 * 60_000;

      if (candles.length > 0) {
        this.cache.set(cacheKey, { candles, expiresAt: now + ttlMs });
        return candles;
      }

      if (cached && cached.candles.length > 0) {
        return cached.candles;
      }
      return [];
    } catch (err) {
      console.error('[yahoo] Fetch failed', {
        symbol,
        ticker: info.ticker,
        interval,
        error: err instanceof Error ? err.message : String(err),
      });
      if (cached && cached.candles.length > 0) {
        return cached.candles;
      }
      throw err;
    }
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void {
    const info = resolveUsYahooSymbol(symbol);
    if (!info) return () => {};

    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastTimestamp = 0;

    const isIntraday = ['1m', '5m', '15m', '30m', '1h', '4h'].includes(
      interval.trim().toLowerCase(),
    );
    const delayMs = isIntraday ? 30_000 : 5 * 60_000;

    const poll = async () => {
      if (closed) return;
      try {
        const candles = await this.getHistory(symbol, interval, 2);
        const latest = candles[candles.length - 1];
        if (latest && !closed && latest.timestamp >= lastTimestamp) {
          lastTimestamp = latest.timestamp;
          onCandle(latest);
        }
      } catch (err) {
        console.warn('[yahoo] poll error', {
          symbol,
          interval,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (!closed) {
          timer = setTimeout(poll, delayMs);
        }
      }
    };

    timer = setTimeout(poll, delayMs);
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
    };
  }
}
