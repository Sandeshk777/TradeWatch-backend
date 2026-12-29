import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { BinanceProvider } from './providers/binance.js';
import { CoinbaseProvider } from './providers/coinbase.js';
import { IndianMarketProvider } from './providers/indian.js';
import { YahooProvider } from './providers/yahoo.js';
import { FallbackMarketProvider, RoutedMarketProvider } from './providers/provider.js';
import { Hub } from './hub.js';

const cryptoProvider = new FallbackMarketProvider([
  new BinanceProvider(),
  new CoinbaseProvider(),
]);
const indianProvider = new IndianMarketProvider();
const yahooProvider = new YahooProvider();
const provider = new RoutedMarketProvider(cryptoProvider, indianProvider, yahooProvider);
const hub = new Hub(provider);

const app = express();
app.use(
  cors({
    exposedHeaders: [
      'X-Market-Kind',
      'X-Market-Source',
      'X-Market-Delayed',
      'X-Market-Currency',
      'X-Market-Note',
    ],
  }),
);

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/candles', async (req, res) => {
  const symbol = String(req.query.symbol ?? 'BTCUSDT').toUpperCase();
  const interval = String(req.query.interval ?? '1m');
  const limit = Math.min(Number(req.query.limit ?? 500), 1000);
  try {
    const candles = await provider.getHistory(symbol, interval, limit);
    const meta = provider.getMeta(symbol);
    res.setHeader('X-Market-Kind', meta.kind);
    res.setHeader('X-Market-Source', meta.source);
    res.setHeader('X-Market-Delayed', String(meta.delayed));
    res.setHeader('X-Market-Currency', meta.currency);
    if (meta.note) res.setHeader('X-Market-Note', meta.note);
    res.json(candles);
  } catch (e: any) {
    const meta = provider.getMeta(symbol);
    res.setHeader('X-Market-Kind', meta.kind);
    res.setHeader('X-Market-Source', meta.source);
    res.setHeader('X-Market-Delayed', String(meta.delayed));
    res.setHeader('X-Market-Currency', meta.currency);
    if (meta.note) res.setHeader('X-Market-Note', meta.note);
    console.error('[candles] /api/candles failed', {
      symbol,
      interval,
      kind: meta.kind,
      error: e?.message ?? String(e),
    });
    res.status(502).json({ error: e.message });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (client) => {
  client.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.action === 'subscribe') {
        hub.subscribe(client, String(msg.symbol).toUpperCase(), String(msg.interval));
      }
    } catch {
      /* ignore bad messages */
    }
  });
  client.on('close', () => hub.unsubscribeAll(client));
});

const port = Number(process.env.PORT ?? 4000);
server.listen(port, () => console.log(`TradeWatch backend on http://localhost:${port}`));