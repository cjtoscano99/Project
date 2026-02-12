const eventsBody = document.getElementById('eventsBody');
const rowTemplate = document.getElementById('rowTemplate');
const summary = document.getElementById('summary');

const oddsApiKeyInput = document.getElementById('oddsApiKey');
const bankrollInput = document.getElementById('bankroll');
const riskBufferInput = document.getElementById('riskBuffer');
const loadKalshiButton = document.getElementById('loadKalshi');
const scanOddsButton = document.getElementById('scanOdds');
const statusText = document.getElementById('statusText');

let marketRows = [];

function setStatus(message) {
  statusText.textContent = message;
}

function centsToProbability(cents) {
  if (!Number.isFinite(cents) || cents <= 0 || cents >= 100) return null;
  return cents / 100;
}

function deriveMetrics(kalshiProb, bookProb, bankroll, riskBuffer) {
  const edge = bookProb - kalshiProb;
  const payoutPerDollar = (1 - kalshiProb) / kalshiProb;
  const ev = bookProb * payoutPerDollar - (1 - bookProb);
  const kelly = (bookProb * (payoutPerDollar + 1) - 1) / payoutPerDollar;
  const stake = Math.max(0, bankroll * Math.max(0, kelly / 2));
  const shouldBet = edge > riskBuffer && ev > 0;
  return { edge, ev, stake, shouldBet };
}

function renderSummary() {
  const scored = marketRows.filter((entry) => Number.isFinite(entry.bookProb));
  const bets = scored.filter((entry) => entry.shouldBet);
  const totalStake = bets.reduce((sum, item) => sum + item.stake, 0);
  const avgEdge = scored.length ? scored.reduce((sum, item) => sum + item.edge, 0) / scored.length : 0;

  summary.innerHTML = `
    <h2>Scan Summary</h2>
    <div class="summary-grid">
      <div class="stat"><div class="label">Loaded Kalshi Markets</div><div class="value">${marketRows.length}</div></div>
      <div class="stat"><div class="label">Markets with Sportsbook Match</div><div class="value">${scored.length}</div></div>
      <div class="stat"><div class="label">Actionable Bets</div><div class="value">${bets.length}</div></div>
      <div class="stat"><div class="label">Average Edge</div><div class="value">${(avgEdge * 100).toFixed(2)}%</div></div>
      <div class="stat"><div class="label">Total Suggested Stake</div><div class="value">$${totalStake.toFixed(2)}</div></div>
    </div>
  `;
}

function updateRowRecommendation(entry) {
  const bankroll = Number(bankrollInput.value);
  const riskBuffer = Number(riskBufferInput.value) / 100;
  const kalshiProb = centsToProbability(entry.market.yesAskCents);

  if (!kalshiProb || !Number.isFinite(entry.bookProb)) {
    entry.row.querySelector('.edge').textContent = '--';
    entry.row.querySelector('.ev').textContent = '--';
    entry.row.querySelector('.stake').textContent = '--';
    entry.row.querySelector('.recommendation').textContent = 'WAITING FOR ODDS';
    entry.row.querySelector('.recommendation').className = 'recommendation reco-pass';
    return;
  }

  const metrics = deriveMetrics(kalshiProb, entry.bookProb, bankroll, riskBuffer);
  entry.edge = metrics.edge;
  entry.ev = metrics.ev;
  entry.stake = metrics.shouldBet ? metrics.stake : 0;
  entry.shouldBet = metrics.shouldBet;

  const edgeCell = entry.row.querySelector('.edge');
  const evCell = entry.row.querySelector('.ev');
  const stakeCell = entry.row.querySelector('.stake');
  const recoCell = entry.row.querySelector('.recommendation');

  edgeCell.textContent = `${(metrics.edge * 100).toFixed(2)}%`;
  evCell.textContent = metrics.ev.toFixed(3);
  stakeCell.textContent = metrics.shouldBet ? metrics.stake.toFixed(2) : '0.00';
  recoCell.textContent = metrics.shouldBet ? 'BET YES' : 'PASS';

  edgeCell.classList.toggle('negative', metrics.edge < 0);
  evCell.classList.toggle('negative', metrics.ev < 0);
  recoCell.className = `recommendation ${metrics.shouldBet ? 'reco-bet' : 'reco-pass'}`;
}

function addMarketRow(market) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);

  row.querySelector('.market-title').textContent = market.title;
  row.querySelector('.meta').textContent = `${market.ticker} • closes ${new Date(market.closeTime).toLocaleString()}`;

  const sportInput = row.querySelector('.sport-key');
  sportInput.value = market.sportKey || '';

  const matchupCell = row.querySelector('.matchup');
  matchupCell.textContent = Array.isArray(market.teams) ? market.teams.join(' vs ') : 'Not a team-vs-team market';

  const kalshiCell = row.querySelector('.kalshi-yes');
  kalshiCell.textContent = Number.isFinite(market.yesAskCents)
    ? `${market.yesAskCents.toFixed(1)}¢ (${(market.yesAskCents).toFixed(1)}%)`
    : '--';

  const entry = {
    market,
    row,
    sportInput,
    bookProb: null,
    edge: null,
    ev: null,
    stake: 0,
    shouldBet: false
  };

  sportInput.addEventListener('input', () => {
    entry.market.sportKey = sportInput.value.trim();
  });

  eventsBody.append(row);
  marketRows.push(entry);
  updateRowRecommendation(entry);
}

async function loadKalshiMarkets() {
  setStatus('Loading live Kalshi markets...');
  loadKalshiButton.disabled = true;
  scanOddsButton.disabled = true;

  try {
    const response = await fetch('/api/kalshi/markets?limit=80');
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to fetch Kalshi markets.');
    }

    eventsBody.innerHTML = '';
    marketRows = [];

    payload.markets
      .filter((market) => Number.isFinite(market.yesAskCents))
      .forEach(addMarketRow);

    renderSummary();
    setStatus(`Loaded ${marketRows.length} live Kalshi markets.`);
  } catch (error) {
    setStatus(error.message);
  } finally {
    loadKalshiButton.disabled = false;
    scanOddsButton.disabled = false;
  }
}

async function fetchAverageProbability(entry, apiKey) {
  if (!Array.isArray(entry.market.teams) || entry.market.teams.length !== 2) return;
  const sportKey = entry.market.sportKey;
  if (!sportKey) return;

  const [teamA, teamB] = entry.market.teams;

  const query = new URLSearchParams({ apiKey, sportKey, teamA, teamB });
  const response = await fetch(`/api/odds/average?${query.toString()}`);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || `Odds lookup failed for ${entry.market.title}`);
  }

  const teamAKey = teamA.toLowerCase();
  const bestMatch = payload.averages
    .filter((item) => item.nameKey.includes(teamAKey.split(' ')[0]))
    .sort((a, b) => b.sampleSize - a.sampleSize)[0] || payload.averages[0];

  entry.bookProb = bestMatch?.impliedProbability ?? null;
  entry.row.querySelector('.book-prob').textContent = Number.isFinite(entry.bookProb)
    ? `${(entry.bookProb * 100).toFixed(2)}% (${bestMatch.sampleSize} books)`
    : '--';
}

async function scanOdds() {
  const apiKey = oddsApiKeyInput.value.trim();
  if (!apiKey) {
    setStatus('Please provide a The Odds API key to pull live sportsbook prices.');
    return;
  }

  if (!marketRows.length) {
    setStatus('Load Kalshi markets first.');
    return;
  }

  setStatus('Scanning sportsbooks and averaging odds...');
  scanOddsButton.disabled = true;
  loadKalshiButton.disabled = true;

  let matched = 0;
  for (let index = 0; index < marketRows.length; index += 1) {
    const entry = marketRows[index];
    try {
      await fetchAverageProbability(entry, apiKey);
      if (Number.isFinite(entry.bookProb)) matched += 1;
    } catch (_error) {
      entry.bookProb = null;
      entry.row.querySelector('.book-prob').textContent = '--';
    }
    updateRowRecommendation(entry);
    setStatus(`Processed ${index + 1}/${marketRows.length} markets (${matched} sportsbook matches).`);
  }

  renderSummary();
  setStatus(`Finished odds scan. Matched ${matched} of ${marketRows.length} markets.`);

  scanOddsButton.disabled = false;
  loadKalshiButton.disabled = false;
}

loadKalshiButton.addEventListener('click', loadKalshiMarkets);
scanOddsButton.addEventListener('click', scanOdds);
[bankrollInput, riskBufferInput].forEach((input) => {
  input.addEventListener('input', () => {
    marketRows.forEach(updateRowRecommendation);
    renderSummary();
  });
});

renderSummary();
