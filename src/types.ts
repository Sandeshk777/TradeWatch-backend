export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type MarketKind = 'CRYPTO' | 'INDEX' | 'ETF' | 'NAV';

export interface MarketMeta {
  kind: MarketKind;
  source: string;
  delayed: boolean;
  currency: string;
  note?: string;
}
