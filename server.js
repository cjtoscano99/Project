const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 4173;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

const KALSHI_BASE = 'https://api.elections.kalshi.com/trade-api/v2';
const ODDS_BASE = 'https://api.the-odds-api.com/v4';

function respondJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    execFile('curl', ['-sS', '--fail', '-H', 'accept: application/json', url], { maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`curl failed: ${stderr || error.message}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('Invalid JSON response from upstream API.'));
      }
    });
  });
}

function normalizeTeamName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitMatchup(input) {
  const text = String(input || '').replace(/\s+/g, ' ').trim();
  const separators = [/\s+vs\.\s+/i, /\s+vs\s+/i, /\s+@\s+/i, /\s+at\s+/i];
  for (const separator of separators) {
    const parts = text.split(separator).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 2) return parts;
  }
  return null;
}

function detectSportKey(seriesTicker, title) {
  const haystack = `${seriesTicker || ''} ${title || ''}`.toUpperCase();
  if (haystack.includes('NBA')) return 'basketball_nba';
  if (haystack.includes('NFL')) return 'americanfootball_nfl';
  if (haystack.includes('NHL')) return 'icehockey_nhl';
  if (haystack.includes('MLB')) return 'baseball_mlb';
  if (haystack.includes('NCAAF')) return 'americanfootball_ncaaf';
  if (haystack.includes('NCAAB')) return 'basketball_ncaab';
  if (haystack.includes('SOCCER') || haystack.includes('EPL')) return 'soccer_epl';
  return null;
}

async function handleKalshiMarkets(reqUrl, res) {
  const limit = Number(reqUrl.searchParams.get('limit') || '60');
  const cursor = reqUrl.searchParams.get('cursor') || '';
  const query = new URLSearchParams({ status: 'open', limit: String(Math.min(limit, 200)) });
  if (cursor) query.set('cursor', cursor);

  try {
    const payload = await fetchJson(`${KALSHI_BASE}/markets?${query.toString()}`);
    const mapped = (payload.markets || []).map((market) => {
      const yesAskCents = Number.isFinite(market.yes_ask) ? market.yes_ask : null;
      const noAskCents = Number.isFinite(market.no_ask) ? market.no_ask : null;
      const title = market.title || market.subtitle || market.ticker;
      const matchup = splitMatchup(title);

      return {
        ticker: market.ticker,
        title,
        subtitle: market.subtitle,
        eventTicker: market.event_ticker,
        seriesTicker: market.series_ticker,
        closeTime: market.close_time,
        status: market.status,
        yesAskCents,
        noAskCents,
        lastPrice: Number.isFinite(market.last_price) ? market.last_price : null,
        volume: Number.isFinite(market.volume) ? market.volume : null,
        sportKey: detectSportKey(market.series_ticker, title),
        teams: matchup
      };
    });

    respondJson(res, 200, { cursor: payload.cursor || null, markets: mapped });
  } catch (error) {
    respondJson(res, 502, { error: `Kalshi fetch failed: ${error.message}` });
  }
}

function impliedProbabilityFromAmerican(odds) {
  if (odds > 0) return 100 / (odds + 100);
  return Math.abs(odds) / (Math.abs(odds) + 100);
}

async function handleAverageOdds(reqUrl, res) {
  const apiKey = reqUrl.searchParams.get('apiKey');
  const sportKey = reqUrl.searchParams.get('sportKey');
  const teamA = reqUrl.searchParams.get('teamA');
  const teamB = reqUrl.searchParams.get('teamB');

  if (!apiKey || !sportKey || !teamA || !teamB) {
    respondJson(res, 400, { error: 'apiKey, sportKey, teamA, and teamB are required.' });
    return;
  }

  const targetA = normalizeTeamName(teamA);
  const targetB = normalizeTeamName(teamB);

  const oddsUrl = `${ODDS_BASE}/sports/${encodeURIComponent(sportKey)}/odds?apiKey=${encodeURIComponent(apiKey)}&regions=us&markets=h2h&oddsFormat=american`;

  try {
    const events = await fetchJson(oddsUrl);

    const matchedEvent = events.find((event) => {
      const home = normalizeTeamName(event.home_team);
      const away = normalizeTeamName(event.away_team);
      return (home.includes(targetA) && away.includes(targetB)) || (home.includes(targetB) && away.includes(targetA));
    });

    if (!matchedEvent) {
      respondJson(res, 404, { error: 'No matching sportsbook event found for this Kalshi matchup.' });
      return;
    }

    const allOutcomes = [];
    for (const bookmaker of matchedEvent.bookmakers || []) {
      const market = (bookmaker.markets || []).find((m) => m.key === 'h2h');
      if (!market) continue;
      for (const outcome of market.outcomes || []) {
        if (!Number.isFinite(outcome.price)) continue;
        allOutcomes.push({ name: outcome.name, price: outcome.price, bookmaker: bookmaker.key });
      }
    }

    const grouped = new Map();
    for (const outcome of allOutcomes) {
      const key = normalizeTeamName(outcome.name);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(outcome);
    }

    const averages = [];
    for (const [nameKey, prices] of grouped.entries()) {
      const avgAmerican = prices.reduce((sum, item) => sum + item.price, 0) / prices.length;
      averages.push({
        nameKey,
        sampleName: prices[0].name,
        avgAmerican,
        impliedProbability: impliedProbabilityFromAmerican(avgAmerican),
        sampleSize: prices.length
      });
    }

    respondJson(res, 200, {
      event: {
        id: matchedEvent.id,
        homeTeam: matchedEvent.home_team,
        awayTeam: matchedEvent.away_team,
        commenceTime: matchedEvent.commence_time
      },
      averages
    });
  } catch (error) {
    respondJson(res, 502, { error: `Odds fetch failed: ${error.message}` });
  }
}

function handleStatic(reqUrl, res) {
  const urlPath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  const relativePath = path.normalize(urlPath).replace(/^([/\\])+/, '');
  const resolved = path.join(ROOT, relativePath);

  if (!resolved.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(resolved);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host}`);

  if (reqUrl.pathname === '/api/kalshi/markets') {
    await handleKalshiMarkets(reqUrl, res);
    return;
  }

  if (reqUrl.pathname === '/api/odds/average') {
    await handleAverageOdds(reqUrl, res);
    return;
  }

  handleStatic(reqUrl, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running at http://0.0.0.0:${PORT}`);
});
