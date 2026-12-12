'use strict';
/* Token Launch Radar board.
   Rows arrive as compact tuples from data.js, ranked by expected value:
   value if launched (size curve x category residual x momentum tilt x age
   tilt) times token odds from the runtime logistic fit. This file renders
   the board, the filters, the three-way compare tray and each detail view,
   and rebuilds the same farm plan the board file carries. */
const radarData = window.RADAR_DATA;
const boardRows = radarData.rows.map((tuple, tupleIndex) => ({
  rank: tupleIndex + 1,
  slug: tuple[0],
  name: tuple[1],
  category: radarData.categories[tuple[2]],
  chains: tuple[3].split('|').filter((chainName) => chainName.length > 0),
  tvlUsd: tuple[4] * 1000000,
  change7d: tuple[5],
  ageDays: tuple[6],
  valueIfLaunchedUsd: tuple[7] * 1000,
  tokenOdds: tuple[8] / 1000,
  expectedValueUsd: tuple[9] * 1000,
  watchlisted: tuple[10] === 1,
  categoryFactor: tuple[11],
  momentumTilt: tuple[12],
  ageTilt: tuple[13],
}));
const rowBySlug = new Map(boardRows.map((row) => [row.slug, row]));
const maxLogExpected = Math.log10(boardRows[0].expectedValueUsd);
const minLogExpected = Math.log10(boardRows[boardRows.length - 1].expectedValueUsd);
const viewRoot = document.getElementById('view');

function escapeHtml(rawText) {
  return String(rawText)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function moneyShort(usdValue) {
  const tiers = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  const matchedTier = tiers.find(([floor]) => Math.abs(usdValue) >= floor);
  const rendered = matchedTier
    ? `$${(usdValue / matchedTier[0]).toFixed(usdValue / matchedTier[0] >= 100 ? 0 : 2)}${matchedTier[1]}`
    : `$${Math.round(usdValue).toLocaleString('en-US')}`;
  return rendered;
}

function moneyFull(usdValue) {
  return `$${Math.round(usdValue).toLocaleString('en-US')}`;
}

function ageLabel(ageDays) {
  const years = ageDays / 365;
  return years >= 1 ? `${years.toFixed(1)}y` : `${Math.max(1, Math.round(ageDays / 30))}mo`;
}

function changeCell(change7d) {
  const missingCell = '<span class="category-cell">not reported</span>';
  const signedChange =
    change7d === null
      ? missingCell
      : `<span class="${change7d >= 0 ? 'change-up' : 'change-down'}">${change7d >= 0 ? '+' : ''}${change7d.toFixed(1)}%</span>`;
  return signedChange;
}

const CATEGORY_CORE_ACTION = {
  Lending: 'supply a stablecoin or blue-chip asset to a lending market and borrow a small amount against it',
  Dexs: 'provide liquidity to a busy pair and route a few swaps through the pool each week',
  Yield: 'deposit into a flagship vault and let the yield position sit rather than churning it',
  'Yield Aggregator': 'deposit into a flagship vault and let the yield position sit rather than churning it',
  Derivatives: 'open a small, hedged perpetual position and close and reopen it on a weekly rhythm',
  RWA: 'buy a small position in a tokenised real-world asset and hold it through a full payout cycle',
  CDP: 'open a small collateralised position and mint a modest amount of the stable asset against it',
  'Risk Curators': 'deposit into a curated vault and keep the allocation steady across rebalances',
  'Onchain Capital Allocator': 'allocate to a flagship strategy vault and keep the position through several epochs',
  'Liquidity Manager': 'place liquidity through a managed range and rebalance only when the range is left',
  'Leveraged Farming': 'open a modest leveraged yield position with a wide liquidation buffer',
  Launchpad: 'take part in a small launch allocation and keep the account active between sales',
  Privacy: 'route a few small private transfers through the protocol each week',
  'Basis Trading': 'hold a delta-neutral basis position and roll it as funding resets',
  Indexes: 'buy a small basket position and hold it rather than trading around it',
  Farm: 'stake a small liquidity position in a farm pool and harvest on a weekly cadence',
};

function farmStepsFor(row) {
  const homeChain = row.chains[0] ?? 'its home chain';
  const starterSizeUsd = row.tvlUsd >= 500000000 ? 500 : 200;
  const coreAction =
    CATEGORY_CORE_ACTION[row.category] ??
    'use the flagship product with a real, sized position rather than dust-sized test transactions';
  const secondSurface =
    row.chains.length > 1
      ? `Repeat a smaller position on a second of its ${row.chains.length} chains (about $${starterSizeUsd / 2}, 15 minutes, $0.10-$5 in gas) so activity is not tied to one network.`
      : `Add a second product surface on ${homeChain} (about $${starterSizeUsd / 2}, 15 minutes, $0.10-$5 in gas) so the account shows breadth, not one repeated click.`;
  return [
    `Create a dedicated wallet for ${row.name} and fund it on ${homeChain}; keep this wallet separate from daily spending so its history stays readable. Cost $0 to create, about 10 minutes.`,
    `Bridge or buy a starter balance of $${starterSizeUsd}-$${starterSizeUsd * 2} on ${homeChain} and make one small test transaction first. Allow 15 minutes and $0.10-$5 in network fees.`,
    `On ${homeChain}, ${coreAction} with $${starterSizeUsd}-$${starterSizeUsd * 2}. Allow 20 minutes for the first position and check the liquidation or lock terms before confirming.`,
    `Repeat the core action once a week for 4-8 weeks, varying the size slightly each time ($${starterSizeUsd / 4}-$${starterSizeUsd} a week, 5-10 minutes a visit) instead of one burst of activity in a single day.`,
    secondSurface,
    `Hold the position through at least one full month and log dates, amounts and transaction hashes in a note (5 minutes a week, $0). If a token is announced, claim only from the protocol's official site and verify the contract address before signing anything.`,
  ];
}

function parseHashState() {
  const rawHash = window.location.hash.replace(/^#/, '');
  const detailMatch = rawHash.match(/^\/p\/([a-z0-9-]+)$/i);
  const queryText = rawHash.startsWith('/?') ? rawHash.slice(2) : '';
  const params = new URLSearchParams(queryText);
  return {
    detailSlug: detailMatch ? detailMatch[1] : '',
    searchText: params.get('q') ?? '',
    category: params.get('cat') ?? '',
    minOdds: Number(params.get('min') ?? 0),
    sortKey: params.get('sort') ?? 'rank',
    sortDir: params.get('dir') === 'asc' ? 'asc' : 'desc',
    compareSlugs: (params.get('cmp') ?? '').split(',').filter((slug) => rowBySlug.has(slug)).slice(0, 3),
  };
}

function writeHashState(state) {
  const params = new URLSearchParams();
  const setters = [
    ['q', state.searchText],
    ['cat', state.category],
    ['min', state.minOdds > 0 ? String(state.minOdds) : ''],
    ['sort', state.sortKey === 'rank' ? '' : state.sortKey],
    ['dir', state.sortKey === 'rank' ? '' : state.sortDir],
    ['cmp', state.compareSlugs.join(',')],
  ];
  setters.forEach(([key, value]) => {
    const applySetter = value ? () => params.set(key, value) : () => params.delete(key);
    applySetter();
  });
  const queryText = params.toString();
  window.location.hash = queryText ? `/?${queryText}` : '/';
}

const SORT_ACCESSORS = {
  rank: (row) => row.rank,
  name: (row) => row.name.toLowerCase(),
  category: (row) => row.category.toLowerCase(),
  tvl: (row) => row.tvlUsd,
  change: (row) => row.change7d ?? -9999,
  age: (row) => row.ageDays,
  value: (row) => row.valueIfLaunchedUsd,
  odds: (row) => row.tokenOdds,
  expected: (row) => row.expectedValueUsd,
};

function visibleRows(state) {
  const needle = state.searchText.trim().toLowerCase();
  const filtered = boardRows.filter((row) => {
    const matchesSearch =
      needle.length === 0 ||
      row.name.toLowerCase().includes(needle) ||
      row.slug.includes(needle) ||
      row.category.toLowerCase().includes(needle) ||
      row.chains.join(' ').toLowerCase().includes(needle);
    const matchesCategory = state.category.length === 0 || row.category === state.category;
    return matchesSearch && matchesCategory && row.tokenOdds >= state.minOdds;
  });
  const accessor = SORT_ACCESSORS[state.sortKey] ?? SORT_ACCESSORS.rank;
  const direction = state.sortKey === 'rank' ? 1 : state.sortDir === 'asc' ? 1 : -1;
  return filtered.sort((left, right) => {
    const leftValue = accessor(left);
    const rightValue = accessor(right);
    const ordering =
      typeof leftValue === 'string'
        ? leftValue.localeCompare(rightValue)
        : leftValue - rightValue;
    return ordering !== 0 ? ordering * direction : left.rank - right.rank;
  });
}

function categoryOptions(selectedCategory) {
  const categories = [...new Set(boardRows.map((row) => row.category))].sort();
  const optionTags = categories.map(
    (category) =>
      `<option value="${escapeHtml(category)}"${category === selectedCategory ? ' selected' : ''}>${escapeHtml(category)}</option>`,
  );
  return `<option value="">All categories</option>${optionTags.join('')}`;
}

function compareTrayHtml(state) {
  const cards = state.compareSlugs.map((slug) => {
    const row = rowBySlug.get(slug);
    return `<article class="compare-card">
      <h3>#${row.rank} ${escapeHtml(row.name)}</h3>
      <div class="category-cell">${escapeHtml(row.category)} · ${escapeHtml(row.chains.slice(0, 4).join(', '))}${row.chains.length > 4 ? ` +${row.chains.length - 4} more` : ''}</div>
      <dl>
        <dt>TVL</dt><dd>${moneyShort(row.tvlUsd)}</dd>
        <dt>7d growth</dt><dd>${row.change7d === null ? 'not reported' : `${row.change7d.toFixed(1)}%`}</dd>
        <dt>Age</dt><dd>${ageLabel(row.ageDays)}</dd>
        <dt>Value if launched</dt><dd>${moneyShort(row.valueIfLaunchedUsd)}</dd>
        <dt>Token odds</dt><dd>${Math.round(row.tokenOdds * 100)}%</dd>
        <dt>Expected value</dt><dd>${moneyShort(row.expectedValueUsd)}</dd>
      </dl>
    </article>`;
  });
  return cards.length > 0 ? `<section class="compare-tray">${cards.join('')}</section>` : '';
}

function boardTableHtml(state, rows) {
  const headerCells = [
    ['rank', 'Rank', 'left'],
    ['name', 'Protocol', 'left'],
    ['category', 'Category', 'left'],
    ['tvl', 'TVL', ''],
    ['change', '7d', ''],
    ['age', 'Age', ''],
    ['value', 'Value if launched', ''],
    ['odds', 'Odds', ''],
    ['expected', 'Expected value', ''],
  ]
    .map(([key, label, alignment]) => {
      const sortMark =
        state.sortKey === key
          ? ` <span class="sort-mark">${state.sortDir === 'asc' ? '▲' : '▼'}</span>`
          : '';
      return `<th class="${alignment}" data-sort="${key}" title="Sort by ${label}">${label}${sortMark}</th>`;
    })
    .join('');
  const bodyRows = rows
    .map((row) => {
      const barShare =
        ((Math.log10(row.expectedValueUsd) - minLogExpected) /
          (maxLogExpected - minLogExpected)) *
        100;
      const watchBadge = row.watchlisted ? '<span class="watch-badge">watchlist</span>' : '';
      const compareChecked = state.compareSlugs.includes(row.slug) ? ' checked' : '';
      return `<tr>
        <td class="left rank-cell">${row.rank}</td>
        <td class="left"><a class="protocol-name" href="#/p/${row.slug}">${escapeHtml(row.name)}</a>${watchBadge}</td>
        <td class="left category-cell">${escapeHtml(row.category)}</td>
        <td>${moneyShort(row.tvlUsd)}</td>
        <td>${changeCell(row.change7d)}</td>
        <td>${ageLabel(row.ageDays)}</td>
        <td>${moneyShort(row.valueIfLaunchedUsd)}</td>
        <td class="odds-cell">${Math.round(row.tokenOdds * 100)}%</td>
        <td class="ev-cell">${moneyShort(row.expectedValueUsd)}<span class="ev-bar" style="width:${Math.max(4, barShare).toFixed(1)}%"></span></td>
        <td><input class="compare-box" type="checkbox" data-compare="${row.slug}"${compareChecked} title="Compare ${escapeHtml(row.name)} (up to 3)"></td>
      </tr>`;
    })
    .join('');
  const tableBody =
    rows.length > 0
      ? bodyRows
      : '<tr><td colspan="10" class="empty-note">No protocol matches these filters. Loosen the search or the minimum odds.</td></tr>';
  return `<div class="board-wrap"><table class="board">
    <thead><tr>${headerCells}<th title="Tick up to three protocols to compare">Cmp</th></tr></thead>
    <tbody>${tableBody}</tbody>
  </table></div>`;
}

function renderBoard(state) {
  const rows = visibleRows(state);
  viewRoot.innerHTML = `
    <section class="controls" aria-label="Board filters">
      <label>Search <input type="search" id="filter-search" value="${escapeHtml(state.searchText)}" placeholder="name, category, chain"></label>
      <label>Category <select id="filter-category">${categoryOptions(state.category)}</select></label>
      <label>Min odds <input type="range" id="filter-odds" min="0" max="0.9" step="0.05" value="${state.minOdds}"> <span id="odds-readout">${Math.round(state.minOdds * 100)}%</span></label>
      <span class="result-count"><strong>${rows.length}</strong> of ${boardRows.length} ranked · tick Cmp to compare up to 3</span>
    </section>
    ${compareTrayHtml(state)}
    ${boardTableHtml(state, rows)}`;
  const searchInput = document.getElementById('filter-search');
  searchInput.addEventListener('input', () => {
    state.searchText = searchInput.value;
    const rowsNow = visibleRows(state);
    const tableHost = viewRoot.querySelector('.board-wrap');
    const freshTable = document.createElement('div');
    freshTable.innerHTML = boardTableHtml(state, rowsNow);
    tableHost.replaceWith(freshTable.firstElementChild);
    viewRoot.querySelector('.result-count').innerHTML =
      `<strong>${rowsNow.length}</strong> of ${boardRows.length} ranked · tick Cmp to compare up to 3`;
    bindBoardEvents(state);
  });
  searchInput.addEventListener('change', () => writeHashState(state));
  document.getElementById('filter-category').addEventListener('change', (changeEvent) => {
    state.category = changeEvent.target.value;
    writeHashState(state);
  });
  const oddsInput = document.getElementById('filter-odds');
  oddsInput.addEventListener('input', () => {
    document.getElementById('odds-readout').textContent =
      `${Math.round(Number(oddsInput.value) * 100)}%`;
  });
  oddsInput.addEventListener('change', () => {
    state.minOdds = Number(oddsInput.value);
    writeHashState(state);
  });
  bindBoardEvents(state);
}

function bindBoardEvents(state) {
  viewRoot.querySelectorAll('th[data-sort]').forEach((headerCell) => {
    headerCell.addEventListener('click', () => {
      const clickedKey = headerCell.dataset.sort;
      const sameKey = state.sortKey === clickedKey;
      state.sortDir = sameKey && state.sortDir === 'desc' ? 'asc' : 'desc';
      state.sortKey = clickedKey;
      writeHashState(state);
    });
  });
  viewRoot.querySelectorAll('input[data-compare]').forEach((compareBox) => {
    compareBox.addEventListener('change', () => {
      const slug = compareBox.dataset.compare;
      const withoutSlug = state.compareSlugs.filter((kept) => kept !== slug);
      state.compareSlugs = compareBox.checked
        ? [...withoutSlug, slug].slice(-3)
        : withoutSlug;
      writeHashState(state);
    });
  });
}

function tiltRowHtml(label, factor) {
  const fillShare = Math.min(100, Math.max(4, ((factor - 0.6) / 0.9) * 100));
  return `<div class="tilt-row"><span>${label}</span>
    <span class="tilt-track"><span class="tilt-fill" style="width:${fillShare.toFixed(1)}%"></span></span>
    <strong>&times;${factor.toFixed(3)}</strong></div>`;
}

function renderDetail(row) {
  const farmItems = farmStepsFor(row)
    .map((step) => `<li>${escapeHtml(step)}</li>`)
    .join('');
  const watchNote = row.watchlisted
    ? 'On the sealed watchlist (TVL at or above the $50M floor, no token recorded).'
    : 'Below the watchlist floor or outside its rule; ranked anyway, the floor is never the ceiling.';
  viewRoot.innerHTML = `
    <p><a class="back-link" href="#/">&larr; Back to the board</a></p>
    <section class="detail-head">
      <div>
        <h2>#${row.rank} ${escapeHtml(row.name)}</h2>
        <p class="detail-sub">${escapeHtml(row.category)} · ${escapeHtml(row.chains.join(', '))} · records no token in the sealed snapshot</p>
      </div>
      <div class="masthead-figure">
        <span class="figure-number">${moneyShort(row.expectedValueUsd)}</span>
        <span class="figure-label">expected value<br>rank ${row.rank} of ${boardRows.length}</span>
      </div>
    </section>
    <section class="detail-grid">
      <article class="panel">
        <h3>How the number is built</h3>
        <dl class="stat-rows">
          <dt>TVL (sealed snapshot)</dt><dd>${moneyFull(row.tvlUsd)}</dd>
          <dt>7-day TVL growth</dt><dd>${row.change7d === null ? 'not reported' : `${row.change7d.toFixed(2)}%`}</dd>
          <dt>Tracked age</dt><dd>${ageLabel(row.ageDays)} (${row.ageDays} days)</dd>
          <dt>Value if launched</dt><dd>${moneyFull(row.valueIfLaunchedUsd)}</dd>
          <dt>Token odds</dt><dd>${(row.tokenOdds * 100).toFixed(1)}%</dd>
          <dt>Expected value</dt><dd>${moneyFull(row.expectedValueUsd)}</dd>
        </dl>
        ${tiltRowHtml('Category residual', row.categoryFactor)}
        ${tiltRowHtml('Momentum tilt', row.momentumTilt)}
        ${tiltRowHtml('Age tilt', row.ageTilt)}
        <p class="category-cell">${watchNote} The size curve is fit on 128 market-cap peers; momentum uses tanh(7d/20) so one wild week cannot dominate, and the age tilt rewards younger protocols only mildly.</p>
      </article>
      <article class="panel">
        <h3>Farm plan</h3>
        <ol class="farm-steps">${farmItems}</ol>
      </article>
    </section>`;
}

function renderFromHash() {
  const state = parseHashState();
  const detailRow = state.detailSlug ? rowBySlug.get(state.detailSlug) : undefined;
  document.body.classList.toggle('detail-view', Boolean(detailRow));
  const renderAction = detailRow ? () => renderDetail(detailRow) : () => renderBoard(state);
  renderAction();
  document.getElementById('ranked-count').textContent = String(boardRows.length);
}

window.addEventListener('hashchange', renderFromHash);
renderFromHash();
