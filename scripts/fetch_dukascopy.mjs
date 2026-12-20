// Tai nen M1 tu Dukascopy (mien phi, khong can token) va luu vao data/<SYMBOL>/M1/YYYY-MM.csv
// Chay: node scripts/fetch_dukascopy.mjs   (Node 20+, can goi: npm i dukascopy-node)
import { getHistoricalRates } from 'dukascopy-node';
import fs from 'node:fs';
import path from 'node:path';

const INSTRUMENT = (process.env.INSTRUMENT || 'xauusd').toLowerCase();
const SYMBOL     = process.env.SYMBOL || 'XAU_USD';
const YEARS      = Math.max(1, Math.min(20, Number(process.env.YEARS || 5)));
const PRICE      = (process.env.PRICE || 'bid').toLowerCase();   // bid | ask
const DIGITS     = Number(process.env.DIGITS || 3);
const FROM_ENV   = (process.env.FROM || '').trim();               // YYYY-MM-DD (tuy chon)
const REBUILD    = process.env.REBUILD === 'true';
const OUT_DIR    = path.join('data', SYMBOL, 'M1');
const INDEX      = path.join(OUT_DIR, 'index.json');
const MIN = 60_000;

const pad = n => String(n).padStart(2, '0');
const monthKey = ms => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const monthStart = ms => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const nextMonth  = ms => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const iso = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const round = x => Number(x.toFixed(DIGITS));

function readMonth(file) {
  const m = new Map();
  if (!fs.existsSync(file)) return m;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const ln of lines) {
    if (!ln || ln.startsWith('time')) continue;
    const p = ln.split(',');
    const t = Number(p[0]);
    if (Number.isFinite(t)) m.set(t, ln);
  }
  return m;
}

function writeMonth(file, map) {
  const keys = [...map.keys()].sort((a, b) => a - b);
  const body = 'time,open,high,low,close,volume\n' + keys.map(k => map.get(k)).join('\n') + '\n';
  fs.writeFileSync(file, body);
  return { count: keys.length, first: keys[0], last: keys[keys.length - 1] };
}

async function fetchRange(from, to) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return await getHistoricalRates({
        instrument: INSTRUMENT,
        dates: { from: new Date(from), to: new Date(to) },
        timeframe: 'm1',
        priceType: PRICE,
        format: 'json',
        volumes: true,
        batchSize: 10,
        pauseBetweenBatchesMs: 500,
        retryCount: 3,
      });
    } catch (e) {
      console.warn(`  Loi lan ${attempt}: ${e.message || e}`);
      if (attempt === 4) throw e;
      await sleep(5000 * attempt);
    }
  }
}

function loadIndex() {
  try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { return null; }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const now = Date.now();
  const end = Math.floor(now / MIN) * MIN - MIN;          // bo nen dang chay
  const idx = REBUILD ? null : loadIndex();

  let start;
  if (FROM_ENV) start = Date.parse(FROM_ENV + 'T00:00:00Z');
  else if (idx && idx.last) start = idx.last - 2 * 3600_000;   // chong 2 gio de va lo hong
  else { const d = new Date(now); start = Date.UTC(d.getUTCFullYear() - YEARS, d.getUTCMonth(), d.getUTCDate()); }
  if (!Number.isFinite(start)) throw new Error('FROM khong hop le, dung dang YYYY-MM-DD');

  console.log(`Dukascopy ${INSTRUMENT} M1 ${PRICE} | ${iso(start)} -> ${iso(end)} UTC`);
  let added = 0;
  for (let ms = monthStart(start); ms < end; ms = nextMonth(ms)) {
    const from = Math.max(ms, start);
    const to = Math.min(nextMonth(ms), end + MIN);
    const key = monthKey(ms);
    const file = path.join(OUT_DIR, `${key}.csv`);
    process.stdout.write(`- ${key}: `);
    const rows = await fetchRange(from, to);
    const map = readMonth(file);
    const before = map.size;
    for (const r of rows || []) {
      const t = Number(r.timestamp);
      if (!Number.isFinite(t) || t < ms || t >= nextMonth(ms) || t > end) continue;
      const o = round(r.open), h = round(r.high), l = round(r.low), c = round(r.close);
      if (![o, h, l, c].every(Number.isFinite)) continue;
      const v = Number.isFinite(r.volume) ? Number(r.volume.toFixed(2)) : 0;
      map.set(t, `${t},${o},${h},${l},${c},${v}`);
    }
    if (map.size === 0) { console.log('khong co du lieu'); continue; }
    const s = writeMonth(file, map);
    added += s.count - before;
    console.log(`${rows?.length || 0} nen tai ve, file co ${s.count} nen (+${s.count - before})`);
  }

  // Cap nhat index.json tu cac file thang thuc te
  const files = fs.readdirSync(OUT_DIR).filter(f => /^\d{4}-\d{2}\.csv$/.test(f)).sort();
  const months = [];
  let total = 0;
  for (const f of files) {
    const map = readMonth(path.join(OUT_DIR, f));
    if (!map.size) continue;
    const keys = [...map.keys()].sort((a, b) => a - b);
    months.push({ file: f, from: keys[0], to: keys[keys.length - 1], count: keys.length });
    total += keys.length;
  }
  const index = {
    symbol: SYMBOL, source: 'dukascopy', instrument: INSTRUMENT, price: PRICE, tf: 'M1',
    timeUnit: 'ms', timezone: 'UTC', digits: DIGITS,
    columns: ['time', 'open', 'high', 'low', 'close', 'volume'],
    first: months[0]?.from ?? null, last: months.at(-1)?.to ?? null,
    total, updated: new Date().toISOString(), months,
  };
  fs.writeFileSync(INDEX, JSON.stringify(index, null, 1));
  console.log(`Xong. Them ${added} nen. Tong ${total} nen, ${months.length} file thang.`);
  if (index.first) console.log(`Tu ${iso(index.first)} den ${iso(index.last)} UTC`);
}

main().catch(e => { console.error('THAT BAI:', e); process.exit(1); });
