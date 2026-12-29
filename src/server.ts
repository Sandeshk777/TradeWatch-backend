import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { BinanceProvider } from './providers/binance.js';
import { CoinbaseProvider } from './providers/coinbase.js';
import { FallbackMarketProvider } from './providers/provider.js';
import { Hub } from './hub.js';

const provider = new FallbackMarketProvider([
  new BinanceProvider(),
  new CoinbaseProvider(),
]); // later: pick by process.env.PROVIDER
const hub = new Hub(provider);

const app = express();
app.use(cors());

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/candles', async (req, res) => {
  const symbol = String(req.query.symbol ?? 'BTCUSDT').toUpperCase();
  const interval = String(req.query.interval ?? '1m');
  const limit = Math.min(Number(req.query.limit ?? 500), 1000);
  try {
    res.json(await provider.getHistory(symbol, interval, limit));
  } catch (e: any) {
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