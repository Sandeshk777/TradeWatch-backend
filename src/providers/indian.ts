import type { Candle, MarketMeta } from '../types.js';
import type { MarketProvider } from './provider.js';

const YAHOO_HOSTS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];

const MFAPI_BASE = 'https://api.mfapi.in/mf';

interface IndianSymbolInfo {
  kind: 'INDEX' | 'ETF' | 'NAV';
  ticker: string; // Yahoo ticker or MFAPI scheme code
  currency: 'INR';
}

const INDEX_ALIASES: Record<string, string> = {
  NIFTY: '^NSEI',
  NIFTY50: '^NSEI',
  '^NSEI': '^NSEI',
  BANKNIFTY: '^NSEBANK',
  '^NSEBANK': '^NSEBANK',
  SENSEX: '^BSESN',
  '^BSESN': '^BSESN',
};

const MF_ALIASES: Record<string, string> = {
  UTINIFTY50: '120716',
  HDFCNIFTY50: '120684',
  HDFCSENSEX: '119063',
  ICICINIFTY50: '120586',
};

export function resolveIndianSymbol(rawSymbol: string): IndianSymbolInfo | null {
  const upper = rawSymbol.trim().toUpperCase();
  if (!upper) return null;

  if (INDEX_ALIASES[upper]) {
    return { kind: 'INDEX', ticker: INDEX_ALIASES[upper], currency: 'INR' };
  }

  if (upper.endsWith('.NS') || upper.endsWith('.BO')) {
    return { kind: 'ETF', ticker: upper, currency: 'INR' };
  }

  if (upper.startsWith('MF:') || upper.startsWith('MF_')) {
    const code = upper.slice(3).trim();
    if (/^\d{5,7}$/.test(code)) {
      return { kind: 'NAV', ticker: code, currency: 'INR' };
    }
  }

  if (MF_ALIASES[upper]) {
    return { kind: 'NAV', ticker: MF_ALIASES[upper], currency: 'INR' };
  }

  if (/^\d{6}$/.test(upper)) {
    return { kind: 'NAV', ticker: upper, currency: 'INR' };
  }

  return null;
}

export function isIndianSymbol(symbol: string): boolean {
  return resolveIndianSymbol(symbol) !== null;
}

function mapYahooInterval(interval: string): {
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

function aggregateCandles(candles: Candle[], bucketMs: number): Candle[] {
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

function parseDdMmYyyyToMs(dateStr: string): number {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return NaN;
  const day = Number(parts[0]);
  const month = Number(parts[1]);
  const year = Number(parts[2]);
  if (!day || !month || !year) return NaN;
  return Date.UTC(year, month - 1, day);
}

function isIndianMarketOpenNow(): boolean {
  const now = new Date();
  // Convert to IST (UTC+5:30)
  const istMs = now.getTime() + 330 * 60_000;
  const ist = new Date(istMs);
  const day = ist.getUTCDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false;
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return minutes >= 9 * 60 + 15 && minutes <= 15 * 60 + 30;
}

interface CacheEntry {
  candles: Candle[];
  expiresAt: number;
  source: string;
}

export class IndianMarketProvider implements MarketProvider {
  readonly name = 'IndianMarketProvider';
  private cache = new Map<string, CacheEntry>();

  getMeta(symbol: string): MarketMeta {
    const info = resolveIndianSymbol(symbol);
    if (!info) {
      return { kind: 'INDEX', source: 'Yahoo Finance', delayed: true, currency: 'INR' };
    }
    if (info.kind === 'NAV') {
      return { kind: 'NAV', source: 'AMFI / MFAPI', delayed: true, currency: 'INR' };
    }
    return {
      kind: info.kind,
      source: info.kind === 'ETF' ? 'NSE/BSE (Yahoo)' : 'NSE/BSE Index (Yahoo)',
      delayed: true,
      currency: 'INR',
    };
  }

  async getHistory(symbol: string, interval: string, limit: number): Promise<Candle[]> {
    const info = resolveIndianSymbol(symbol);
    if (!info) {
      throw new Error(`Unsupported Indian market symbol: ${symbol}`);
    }

    const cacheKey = `${info.kind}:${info.ticker}:${interval}:${limit}`;
    const cached = this.cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.candles;
    }

    try {
      const candles =
        info.kind === 'NAV'
          ? await this.fetchMfNav(info.ticker, interval, limit)
          : await this.fetchYahooCandles(info.ticker, interval, limit);

      const isIntraday = ['1m', '5m', '15m', '30m', '1h', '4h'].includes(
        interval.trim().toLowerCase(),
      );
      const ttlMs = info.kind === 'NAV' ? 15 * 60_000 : isIntraday ? 60_000 : 5 * 60_000;

      if (candles.length > 0) {
        this.cache.set(cacheKey, {
          candles,
          expiresAt: now + ttlMs,
          source: info.kind === 'NAV' ? 'MFAPI' : 'Yahoo',
        });
        return candles;
      }

      if (cached && cached.candles.length > 0) {
        console.warn('[indian] Empty response, serving stale cache', { symbol, interval });
        return cached.candles;
      }

      return [];
    } catch (err) {
      console.error('[indian] Fetch failed', {
        symbol,
        ticker: info.ticker,
        kind: info.kind,
        interval,
        error: err instanceof Error ? err.message : String(err),
      });
      if (cached && cached.candles.length > 0) {
        console.warn('[indian] Serving stale cached data after error', { symbol, interval });
        return cached.candles;
      }
      throw err;
    }
  }

  private async fetchYahooCandles(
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
        console.warn('[indian] Yahoo host failed', {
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

  private async fetchMfNav(
    schemeCode: string,
    interval: string,
    limit: number,
  ): Promise<Candle[]> {
    const url = `${MFAPI_BASE}/${encodeURIComponent(schemeCode)}`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TradeWatch/1.0',
      },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`MFAPI error ${res.status}: ${body.slice(0, 120)}`);
    }

    const json = (await res.json()) as {
      data?: Array<{ date?: string; nav?: string }>;
    };
    const rows = Array.isArray(json?.data) ? json.data : [];

    const byTs = new Map<number, Candle>();
    for (const row of rows) {
      if (!row?.date || !row?.nav) continue;
      const ts = parseDdMmYyyyToMs(row.date);
      const nav = Number(row.nav);
      if (Number.isNaN(ts) || Number.isNaN(nav) || nav <= 0) continue;
      byTs.set(ts, {
        timestamp: ts,
        open: nav,
        high: nav,
        low: nav,
        close: nav,
        volume: 0,
      });
    }

    let candles = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
    const key = interval.trim().toLowerCase();
    if (key === '1w' || key === 'w') {
      candles = aggregateCandles(candles, 7 * 86_400_000);
    }
    return candles.slice(-limit);
  }

  subscribe(symbol: string, interval: string, onCandle: (c: Candle) => void): () => void {
    const info = resolveIndianSymbol(symbol);
    if (!info) return () => {};

    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastTimestamp = 0;

    const getPollDelay = () => {
      if (info.kind === 'NAV') return 15 * 60_000;
      if (isIndianMarketOpenNow()) {
        const isIntraday = ['1m', '5m', '15m', '30m', '1h', '4h'].includes(
          interval.trim().toLowerCase(),
        );
        return isIntraday ? 15_000 : 60_000;
      }
      return 5 * 60_000;
    };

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
        console.warn('[indian] poll error', {
          symbol,
          interval,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (!closed) {
          timer = setTimeout(poll, getPollDelay());
        }
      }
    };

    timer = setTimeout(poll, getPollDelay());
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
    };
  }
}
