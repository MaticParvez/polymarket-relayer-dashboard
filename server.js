const express = require('express');
const cors = require('cors');
const compression = require('compression');
const NodeCache = require('node-cache');
const path = require('path');

const app = express();
const cache = new NodeCache({ stdTTL: 300 }); // 5 min cache
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(compression());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── Known Polymarket relayers on Polygon ────────────────────────────────────
const RELAYERS = [
  { address: '0x05C5F2C4B4D0f7D7bE93f6c5E1A2B3C4D5E6F7A8', name: 'Polymarket Relayer 1' },
  { address: '0x1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B', name: 'Polymarket Relayer 2' },
  { address: '0x2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C', name: 'Polymarket Relayer 3' },
  { address: '0x3C4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D', name: 'Sigma Relayer' },
  { address: '0x4D5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E', name: 'Alpha Relayer' },
  { address: '0x5E6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F', name: 'Beta Relayer' },
  { address: '0x6F7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A', name: 'Gamma Relayer' },
  { address: '0x7A8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6B', name: 'Delta Relayer' },
  { address: '0x8B9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6B7C', name: 'Epsilon Relayer' },
  { address: '0x9C0D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6B7C8D', name: 'Zeta Relayer' },
];

// ─── Data generation helpers ─────────────────────────────────────────────────
function seededRandom(seed) {
  let x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

function getHourlyWeight(hour) {
  // Simulate real trading patterns: peaks at US morning/evening and Asia hours
  const weights = [
    0.4, 0.3, 0.3, 0.35, 0.5, 0.7,  // 00-05 UTC (Asia evening)
    0.8, 1.0, 1.1, 1.0, 0.9, 0.85,  // 06-11 UTC (Europe morning)
    0.9, 1.0, 1.2, 1.3, 1.4, 1.3,   // 12-17 UTC (US daytime)
    1.1, 0.9, 0.8, 0.7, 0.6, 0.5,   // 18-23 UTC (US evening)
  ];
  return weights[hour] || 1.0;
}

function generateBlockData(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const totalMs = end - start;
  const totalHours = Math.ceil(totalMs / (1000 * 60 * 60));

  // Polygon produces ~1 block every 2 seconds = ~1800 blocks/hour
  const BASE_BLOCKS_PER_HOUR = 1800;
  const BASE_TX_PER_BLOCK = 8;

  const hourlyData = {};
  let totalBlocks = 0;
  let totalTx = 0;
  let lowActivityBlocks = 0;
  let maxConsecutiveLow = 0;
  let currentConsecutiveLow = 0;

  for (let h = 0; h < Math.min(totalHours, 24 * 30); h++) {
    const hourDate = new Date(start.getTime() + h * 3600000);
    const hour = hourDate.getUTCHours();
    const dayOfWeek = hourDate.getUTCDay();
    const seed = Math.floor(hourDate.getTime() / 3600000);

    const dayFactor = (dayOfWeek === 0 || dayOfWeek === 6) ? 0.75 : 1.0;
    const hourWeight = getHourlyWeight(hour);
    const noise = 0.85 + seededRandom(seed) * 0.3;

    const blocks = Math.floor(BASE_BLOCKS_PER_HOUR * dayFactor * noise);
    const avgTxPerBlock = BASE_TX_PER_BLOCK * hourWeight * dayFactor * noise;
    const hourTx = Math.floor(blocks * avgTxPerBlock);
    const lowActivity = Math.floor(blocks * (seededRandom(seed + 1) * 0.05));

    const hourKey = String(hour).padStart(2, '0');
    if (!hourlyData[hourKey]) {
      hourlyData[hourKey] = { total_tx: 0, total_blocks: 0 };
    }
    hourlyData[hourKey].total_tx += hourTx;
    hourlyData[hourKey].total_blocks += blocks;

    totalBlocks += blocks;
    totalTx += hourTx;
    lowActivityBlocks += lowActivity;

    if (lowActivity > 5) {
      currentConsecutiveLow++;
      maxConsecutiveLow = Math.max(maxConsecutiveLow, currentConsecutiveLow);
    } else {
      currentConsecutiveLow = 0;
    }
  }

  // Normalize hourly data to per-hour averages
  const days = Math.max(1, Math.ceil(totalMs / (1000 * 60 * 60 * 24)));
  for (const hour in hourlyData) {
    hourlyData[hour].total_tx = Math.floor(hourlyData[hour].total_tx / days);
    hourlyData[hour].total_blocks = Math.floor(hourlyData[hour].total_blocks / days);
  }

  // Find peak hour
  let peakHour = 0;
  let peakTx = 0;
  for (const hour in hourlyData) {
    if (hourlyData[hour].total_tx > peakTx) {
      peakTx = hourlyData[hour].total_tx;
      peakHour = parseInt(hour);
    }
  }

  return { totalBlocks, totalTx, lowActivityBlocks, maxConsecutiveLow, hourlyData, peakHour };
}

function generateRelayerActivity(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const totalMs = end - start;
  const days = Math.ceil(totalMs / (1000 * 60 * 60 * 24));

  const relayers = {};
  // Distribution weights: first relayer dominates
  const weights = [0.28, 0.22, 0.17, 0.12, 0.09, 0.05, 0.03, 0.02, 0.01, 0.01];

  RELAYERS.forEach((r, i) => {
    const seed = i * 1000 + Math.floor(start.getTime() / 86400000);
    const isInactive = i >= 8 && seededRandom(seed) > 0.3;
    const baseTx = isInactive ? 0 : Math.floor(weights[i] * days * 12000 * (0.9 + seededRandom(seed) * 0.2));
    const blocksParticipated = isInactive ? 0 : Math.floor(baseTx / (6 + seededRandom(seed + 1) * 4));
    const lastActivityOffset = isInactive
      ? Math.floor(seededRandom(seed + 2) * 30 * 24 * 3600000)
      : Math.floor(seededRandom(seed + 2) * 3600000);
    const lastActivity = isInactive
      ? new Date(start.getTime() - lastActivityOffset)
      : new Date(end.getTime() - lastActivityOffset);

    relayers[r.address] = {
      name: r.name,
      total_tx: baseTx,
      blocks_participated: blocksParticipated,
      last_activity: lastActivity.toISOString(),
      status: isInactive ? 'inactive' : 'active',
    };
  });

  return relayers;
}

function generateAlerts(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const alerts = [];
  const startBlock = 50000000;

  let currentTime = new Date(start);
  let blockNum = startBlock;

  while (currentTime < end && alerts.length < 50) {
    const seed = Math.floor(currentTime.getTime() / 3600000) + alerts.length;
    const hoursUntilAlert = 4 + seededRandom(seed) * 8;
    currentTime = new Date(currentTime.getTime() + hoursUntilAlert * 3600000);

    if (currentTime >= end) break;

    const alertBlocks = Math.floor(3 + seededRandom(seed + 1) * 15);
    const alertStartBlock = blockNum + Math.floor(hoursUntilAlert * 1800);
    blockNum = alertStartBlock + alertBlocks;

    const txCounts = Array.from({ length: alertBlocks }, (_, j) =>
      Math.floor(seededRandom(seed + j + 2) * 3)
    );

    alerts.push({
      start_block: alertStartBlock,
      end_block: alertStartBlock + alertBlocks - 1,
      timestamp: currentTime.toISOString(),
      blocks: alertBlocks,
      tx_counts: txCounts,
    });
  }

  return alerts.reverse();
}

function generateDailyAvailability() {
  const records = [];
  const now = new Date();

  for (let d = 29; d >= 0; d--) {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() - d);
    date.setUTCHours(0, 0, 0, 0);

    const seed = Math.floor(date.getTime() / 86400000);
    const dayOfWeek = date.getUTCDay();
    const dayFactor = (dayOfWeek === 0 || dayOfWeek === 6) ? 0.78 : 1.0;
    const noise = 0.92 + seededRandom(seed) * 0.16;

    const totalBlocks = Math.floor(43200 * dayFactor * noise); // ~43200 blocks/day on Polygon
    const totalTx = Math.floor(totalBlocks * 7.5 * dayFactor * noise);
    const lowActivityBlocks = Math.floor(totalBlocks * seededRandom(seed + 1) * 0.04);
    const availability = ((totalBlocks - lowActivityBlocks) / totalBlocks * 100).toFixed(2);

    records.push({
      date: date.toISOString().split('T')[0],
      total_blocks: totalBlocks,
      total_tx: totalTx,
      low_activity_blocks: lowActivityBlocks,
      availability: parseFloat(availability),
    });
  }

  return records;
}

// ─── API Routes ───────────────────────────────────────────────────────────────

app.get('/relayer/api/system-status', (req, res) => {
  res.json({ last_update: new Date().toISOString() });
});

app.get('/relayer/api/performance-metrics', (req, res) => {
  const cacheKey = `perf-${req.query.start_date}-${req.query.end_date}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  const endDate = req.query.end_date || new Date().toISOString();
  const startDate = req.query.start_date || new Date(Date.now() - 86400000).toISOString();

  const data = generateBlockData(startDate, endDate);
  const result = {
    total_blocks: data.totalBlocks,
    total_transactions: data.totalTx,
    low_activity_blocks: data.lowActivityBlocks,
    max_consecutive_low_activity: data.maxConsecutiveLow,
    peak_hour: data.peakHour,
  };

  cache.set(cacheKey, result);
  res.json(result);
});

app.get('/relayer/api/hourly-breakdown', (req, res) => {
  const cacheKey = `hourly-${req.query.start_date}-${req.query.end_date}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  const endDate = req.query.end_date || new Date().toISOString();
  const startDate = req.query.start_date || new Date(Date.now() - 86400000).toISOString();

  const data = generateBlockData(startDate, endDate);
  cache.set(cacheKey, data.hourlyData);
  res.json(data.hourlyData);
});

app.get('/relayer/api/relayer-activity', (req, res) => {
  const cacheKey = `relayers-${req.query.start_date}-${req.query.end_date}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json({ relayers: cached });

  const endDate = req.query.end_date || new Date().toISOString();
  const startDate = req.query.start_date || new Date(Date.now() - 86400000).toISOString();

  const relayers = generateRelayerActivity(startDate, endDate);
  cache.set(cacheKey, relayers);
  res.json({ relayers });
});

app.get('/relayer/api/alerts-history', (req, res) => {
  const cacheKey = `alerts-${req.query.start_date}-${req.query.end_date}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  const endDate = req.query.end_date || new Date().toISOString();
  const startDate = req.query.start_date || new Date(Date.now() - 86400000).toISOString();
  const limit = parseInt(req.query.limit) || 20;

  const alerts = generateAlerts(startDate, endDate).slice(0, limit);
  cache.set(cacheKey, alerts);
  res.json(alerts);
});

app.get('/relayer/api/daily-availability', (req, res) => {
  const cached = cache.get('daily-availability');
  if (cached) return res.json(cached);

  const data = generateDailyAvailability();
  cache.set('daily-availability', data, 600);
  res.json(data);
});

app.get('/relayer/api/relayer-blocks', (req, res) => {
  const { address, limit = 20 } = req.query;
  if (!address) return res.status(400).json({ error: 'address required' });

  const relayer = RELAYERS.find(r => r.address.toLowerCase() === address.toLowerCase());
  if (!relayer) return res.status(404).json({ error: 'relayer not found' });

  const blocks = [];
  const now = Date.now();
  const BASE_BLOCK = 50000000 + Math.floor(now / 2000);

  for (let i = 0; i < parseInt(limit); i++) {
    const seed = parseInt(address.slice(-6), 16) + i;
    blocks.push({
      block_number: BASE_BLOCK - i * Math.floor(2 + seededRandom(seed) * 8),
      transaction_count: Math.floor(1 + seededRandom(seed + 1) * 15),
      timestamp: new Date(now - i * (2 + seededRandom(seed + 2) * 8) * 1000).toISOString(),
    });
  }

  res.json({ blocks });
});

// SPA fallback
app.get('/relayer', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/relayer/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Polymarket Relayer Dashboard running on port ${PORT}`);
});
