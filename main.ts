// Token launch radar: sealed-snapshot board builder.
// Reads one frozen DefiLlama snapshot, fits both models at runtime from that
// snapshot alone, ranks the clean pre-token field by expected value, and
// writes board.json plus a self-contained dashboard into the output folder.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface SnapshotFile {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

interface ValuedProtocol {
  protocol: SnapshotProtocol;
  ageDays: number;
  sizeCurveUsd: number;
  categoryFactor: number;
  momentumTilt: number;
  ageTilt: number;
  valueIfLaunchedUsd: number;
  tokenOdds: number;
  expectedValueUsd: number;
}

const repoRootDir = dirname(fileURLToPath(import.meta.url));
const EXCLUDED_PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_NAME_PREFIXES = [
  'binance',
  'coinbase',
  'bybit',
  'kraken',
  'bitget',
  'okx',
  'bitfinex',
  'gemini',
];
const WRAPPED_PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX_MARKER = /\s([Vv]\d+|\d+\.\d+)$/;

function recordsToken(protocol: SnapshotProtocol): boolean {
  return protocol.gecko_id !== null || protocol.symbol !== null;
}

// A wrapped, staked or bridged product of a token that already trades is not
// a launch candidate, whatever its own record says about a token.
function isExcludedProduct(protocol: SnapshotProtocol): boolean {
  const categoryExcluded =
    protocol.category !== null && EXCLUDED_PRODUCT_CATEGORIES.has(protocol.category);
  const loweredName = protocol.name.toLowerCase();
  const exchangePrefixed = EXCHANGE_NAME_PREFIXES.some((prefix) =>
    loweredName.startsWith(prefix),
  );
  return (
    categoryExcluded ||
    exchangePrefixed ||
    WRAPPED_PRODUCT_WORD.test(protocol.name) ||
    VERSION_SUFFIX_MARKER.test(protocol.name.trim())
  );
}

function ageInDays(protocol: SnapshotProtocol, asOfDate: string): number {
  const fallbackAgeDays = 365;
  const listedMillis =
    protocol.listed_at === null ? Number.NaN : Date.parse(protocol.listed_at);
  const asOfMillis = Date.parse(asOfDate);
  const measuredAgeDays = Math.round((asOfMillis - listedMillis) / 86400000);
  return Number.isFinite(measuredAgeDays) ? Math.max(0, measuredAgeDays) : fallbackAgeDays;
}

function medianOf(values: number[]): number {
  const sortedValues = [...values].sort((left, right) => left - right);
  const middleIndex = Math.floor(sortedValues.length / 2);
  const oddMedian = sortedValues[middleIndex];
  const evenMedian = (sortedValues[middleIndex - 1] + sortedValues[middleIndex]) / 2;
  return sortedValues.length % 2 === 1 ? oddMedian : evenMedian;
}

// --- Value model -----------------------------------------------------------
// log10(market cap) ~ log10(TVL), fit by ordinary least squares on every
// protocol in the snapshot that records a positive market cap. A category
// residual (median peer residual, shrunk by n/(n+12), weighted 0.5) lifts or
// trims the size curve; seven-day growth and listing age then tilt it.
interface SizeCurveFit {
  interceptLog: number;
  slopeLog: number;
  categoryResidualLog: Map<string, number>;
}

function fitSizeCurve(peers: SnapshotProtocol[]): SizeCurveFit {
  const logTvlValues = peers.map((peer) => Math.log10(peer.tvl_usd));
  const logMcapValues = peers.map((peer) => Math.log10(peer.mcap_usd as number));
  const meanLogTvl = logTvlValues.reduce((sum, value) => sum + value, 0) / peers.length;
  const meanLogMcap = logMcapValues.reduce((sum, value) => sum + value, 0) / peers.length;
  let covarianceSum = 0;
  let varianceSum = 0;
  peers.forEach((_peer, peerIndex) => {
    covarianceSum +=
      (logTvlValues[peerIndex] - meanLogTvl) * (logMcapValues[peerIndex] - meanLogMcap);
    varianceSum += (logTvlValues[peerIndex] - meanLogTvl) ** 2;
  });
  const slopeLog = covarianceSum / varianceSum;
  const interceptLog = meanLogMcap - slopeLog * meanLogTvl;
  const residualsByCategory = new Map<string, number[]>();
  peers.forEach((peer, peerIndex) => {
    const categoryKey = peer.category ?? 'Uncategorised';
    const residualLog =
      logMcapValues[peerIndex] - (interceptLog + slopeLog * logTvlValues[peerIndex]);
    const bucket = residualsByCategory.get(categoryKey) ?? [];
    bucket.push(residualLog);
    residualsByCategory.set(categoryKey, bucket);
  });
  const categoryResidualLog = new Map<string, number>();
  residualsByCategory.forEach((residuals, categoryKey) => {
    const shrinkWeight = residuals.length / (residuals.length + 12);
    categoryResidualLog.set(categoryKey, medianOf(residuals) * shrinkWeight * 0.5);
  });
  return { interceptLog, slopeLog, categoryResidualLog };
}

function momentumTiltFor(protocol: SnapshotProtocol): number {
  const weeklyChange = protocol.change_7d ?? 0;
  return 1 + 0.1 * Math.tanh(weeklyChange / 20);
}

function ageTiltFor(ageDays: number): number {
  const rawAgeTilt = ((ageDays + 180) / 730) ** -0.05;
  return Math.min(1.35, Math.max(0.75, rawAgeTilt));
}

// --- Token odds model ------------------------------------------------------
// Logistic regression fit at runtime on the clean field: clean pre-token
// protocols are the zeroes, clean token-recorded protocols are the ones.
// Features are size, seven-day momentum, age and chain breadth. Training is
// plain deterministic gradient descent, 300 passes, L2 lambda 2 off the
// intercept, so every run lands on byte-identical weights.
function oddsFeatures(protocol: SnapshotProtocol, ageDays: number): number[] {
  return [
    1,
    Math.log10(protocol.tvl_usd) - 7.5,
    Math.tanh((protocol.change_7d ?? 0) / 20),
    Math.log1p(ageDays / 365) - 0.7,
    Math.min(protocol.chains.length, 8) / 4 - 0.5,
  ];
}

function fitTokenOdds(
  trainingRows: { protocol: SnapshotProtocol; ageDays: number; hasToken: number }[],
): number[] {
  const weights = [0, 0, 0, 0, 0];
  const featureRows = trainingRows.map((row) => oddsFeatures(row.protocol, row.ageDays));
  for (let passIndex = 0; passIndex < 300; passIndex += 1) {
    const gradient = [0, 0, 0, 0, 0];
    trainingRows.forEach((row, rowIndex) => {
      const features = featureRows[rowIndex];
      const logit = features.reduce((sum, feature, j) => sum + feature * weights[j], 0);
      const predicted = 1 / (1 + Math.exp(-logit));
      features.forEach((feature, j) => {
        gradient[j] += (predicted - row.hasToken) * feature;
      });
    });
    weights.forEach((_weight, j) => {
      const penalty = j === 0 ? 0 : (2 * weights[j]) / trainingRows.length;
      weights[j] -= 0.05 * (gradient[j] / trainingRows.length + penalty);
    });
  }
  return weights;
}

function tokenOddsFor(
  weights: number[],
  protocol: SnapshotProtocol,
  ageDays: number,
): number {
  const features = oddsFeatures(protocol, ageDays);
  const logit = features.reduce((sum, feature, j) => sum + feature * weights[j], 0);
  return 1 / (1 + Math.exp(-logit));
}

// --- Farm plans ------------------------------------------------------------
// One concrete plan per board row: a dedicated wallet, a sized first
// position, the category's core action repeated on a weekly cadence, a
// second surface, a holding window, and a claim check. Costs and durations
// are stated in every step so a reader can budget before touching anything.
const CATEGORY_CORE_ACTION: Record<string, string> = {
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

function coreActionFor(category: string | null): string {
  const knownAction = category === null ? undefined : CATEGORY_CORE_ACTION[category];
  return (
    knownAction ??
    'use the flagship product with a real, sized position rather than dust-sized test transactions'
  );
}

function farmStepsFor(valued: ValuedProtocol): string[] {
  const protocol = valued.protocol;
  const homeChain = protocol.chains[0] ?? 'its home chain';
  const extraChains = Math.max(0, protocol.chains.length - 1);
  const starterSizeUsd = protocol.tvl_usd >= 500000000 ? 500 : 200;
  const secondSurface =
    extraChains > 0
      ? `Repeat a smaller position on a second of its ${protocol.chains.length} chains (about $${starterSizeUsd / 2}, 15 minutes, $0.10-$5 in gas) so activity is not tied to one network.`
      : `Add a second product surface on ${homeChain} (about $${starterSizeUsd / 2}, 15 minutes, $0.10-$5 in gas) so the account shows breadth, not one repeated click.`;
  return [
    `Create a dedicated wallet for ${protocol.name} and fund it on ${homeChain}; keep this wallet separate from daily spending so its history stays readable. Cost $0 to create, about 10 minutes.`,
    `Bridge or buy a starter balance of $${starterSizeUsd}-$${starterSizeUsd * 2} on ${homeChain} and make one small test transaction first. Allow 15 minutes and $0.10-$5 in network fees.`,
    `On ${homeChain}, ${coreActionFor(protocol.category)} with $${starterSizeUsd}-$${starterSizeUsd * 2}. Allow 20 minutes for the first position and check the liquidation or lock terms before confirming.`,
    `Repeat the core action once a week for 4-8 weeks, varying the size slightly each time ($${starterSizeUsd / 4}-$${starterSizeUsd} a week, 5-10 minutes a visit) instead of one burst of activity in a single day.`,
    secondSurface,
    `Hold the position through at least one full month and log dates, amounts and transaction hashes in a note (5 minutes a week, $0). If a token is announced, claim only from the protocol's official site and verify the contract address before signing anything.`,
  ];
}

// --- Output writing --------------------------------------------------------
function copyTreeInto(sourceDir: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  readdirSync(sourceDir, { withFileTypes: true }).forEach((entry) => {
    const sourcePath = join(sourceDir, entry.name);
    const targetPath = join(targetDir, entry.name);
    const copyAction = entry.isDirectory()
      ? () => copyTreeInto(sourcePath, targetPath)
      : () => copyFileSync(sourcePath, targetPath);
    copyAction();
  });
}

function roundedTo(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

function main(): void {
  const inputFlagIndex = process.argv.indexOf('--input');
  const inputPath =
    inputFlagIndex >= 0 ? process.argv[inputFlagIndex + 1] : '/input/snapshot.json';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as SnapshotFile;
  const watchlistSlugs = new Set(snapshot.watchlist);

  const cleanField = snapshot.protocols.filter(
    (protocol) => !isExcludedProduct(protocol),
  );
  const boardField = cleanField.filter((protocol) => !recordsToken(protocol));
  const excludedCount = snapshot.protocols.filter(
    (protocol) => !recordsToken(protocol) && isExcludedProduct(protocol),
  ).length;
  const tokenRecordedCount = snapshot.protocols.filter(recordsToken).length;

  const mcapPeers = snapshot.protocols.filter(
    (protocol) => protocol.mcap_usd !== null && protocol.mcap_usd > 0,
  );
  const sizeCurve = fitSizeCurve(mcapPeers);
  const oddsWeights = fitTokenOdds(
    cleanField.map((protocol) => ({
      protocol,
      ageDays: ageInDays(protocol, snapshot.as_of),
      hasToken: recordsToken(protocol) ? 1 : 0,
    })),
  );

  const valuedBoard: ValuedProtocol[] = boardField.map((protocol) => {
    const ageDays = ageInDays(protocol, snapshot.as_of);
    const sizeCurveUsd =
      10 ** (sizeCurve.interceptLog + sizeCurve.slopeLog * Math.log10(protocol.tvl_usd));
    const categoryResidualLog =
      sizeCurve.categoryResidualLog.get(protocol.category ?? 'Uncategorised') ?? 0;
    const categoryFactor = 10 ** categoryResidualLog;
    const momentumTilt = momentumTiltFor(protocol);
    const ageTilt = ageTiltFor(ageDays);
    const valueIfLaunchedUsd = sizeCurveUsd * categoryFactor * momentumTilt * ageTilt;
    const tokenOdds = tokenOddsFor(oddsWeights, protocol, ageDays);
    return {
      protocol,
      ageDays,
      sizeCurveUsd,
      categoryFactor,
      momentumTilt,
      ageTilt,
      valueIfLaunchedUsd,
      tokenOdds,
      expectedValueUsd: valueIfLaunchedUsd * tokenOdds,
    };
  });
  valuedBoard.sort((left, right) => {
    const byExpectedValue = right.expectedValueUsd - left.expectedValueUsd;
    return byExpectedValue !== 0
      ? byExpectedValue
      : left.protocol.slug.localeCompare(right.protocol.slug);
  });

  const boardRows = valuedBoard.map((valued, rowIndex) => ({
    slug: valued.protocol.slug,
    name: valued.protocol.name,
    rank: rowIndex + 1,
    implied_value_usd: Math.max(1, Math.round(valued.expectedValueUsd)),
    category: valued.protocol.category,
    chains: valued.protocol.chains,
    tvl_usd: valued.protocol.tvl_usd,
    change_7d: valued.protocol.change_7d,
    age_days: valued.ageDays,
    value_if_launched_usd: Math.round(valued.valueIfLaunchedUsd),
    token_odds: roundedTo(valued.tokenOdds, 4),
    watchlist: watchlistSlugs.has(valued.protocol.slug),
    farm_steps: farmStepsFor(valued),
  }));

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(
    join(outputDir, 'board.json'),
    `${JSON.stringify(
      {
        as_of: snapshot.as_of,
        accounted: {
          total: snapshot.protocols.length,
          ranked: boardRows.length,
          excluded_products: excludedCount,
          token_recorded: tokenRecordedCount,
          watchlist_covered: boardRows.filter((row) => row.watchlist).length,
        },
        rows: boardRows,
      },
      null,
      1,
    )}\n`,
  );

  copyTreeInto(join(repoRootDir, 'dashboard'), join(outputDir, 'dashboard'));
  const screenshotsSource = join(repoRootDir, 'screenshots');
  const screenshotsReady = existsSync(screenshotsSource);
  const copyScreenshots = () =>
    copyTreeInto(screenshotsSource, join(outputDir, 'screenshots'));
  const skipScreenshots = () => mkdirSync(join(outputDir, 'screenshots'), { recursive: true });
  (screenshotsReady ? copyScreenshots : skipScreenshots)();

  // Compact row tuples keep the dashboard source inside the dossier budget:
  // [slug, name, categoryIndex, chains, tvlMillions, change7d, ageDays,
  //  valueThousands, oddsPermille, expectedThousands, watchlist,
  //  categoryFactor, momentumTilt, ageTilt]
  const categoryNames = [
    ...new Set(
      valuedBoard.map((valued) => valued.protocol.category ?? 'Uncategorised'),
    ),
  ].sort();
  const dashboardRows = valuedBoard.map((valued) => [
    valued.protocol.slug,
    valued.protocol.name,
    categoryNames.indexOf(valued.protocol.category ?? 'Uncategorised'),
    valued.protocol.chains.join('|'),
    roundedTo(valued.protocol.tvl_usd / 1000000, 1),
    valued.protocol.change_7d === null ? null : roundedTo(valued.protocol.change_7d, 2),
    valued.ageDays,
    Math.round(valued.valueIfLaunchedUsd / 1000),
    Math.round(valued.tokenOdds * 1000),
    Math.round(valued.expectedValueUsd / 1000),
    watchlistSlugs.has(valued.protocol.slug) ? 1 : 0,
    roundedTo(valued.categoryFactor, 3),
    roundedTo(valued.momentumTilt, 3),
    roundedTo(valued.ageTilt, 3),
  ]);
  const dashboardData = {
    asOf: snapshot.as_of,
    total: snapshot.protocols.length,
    ranked: boardRows.length,
    excluded: excludedCount,
    tokenRecorded: tokenRecordedCount,
    watchlist: snapshot.watchlist.length,
    peers: mcapPeers.length,
    categories: categoryNames,
    rows: dashboardRows,
  };
  writeFileSync(
    join(outputDir, 'dashboard', 'data.js'),
    `window.RADAR_DATA=${JSON.stringify(dashboardData)};\n`,
  );

  const dossierBytes = buildDossier(outputDir, { text_max_bytes: 65536 });
  writeFileSync(join(outputDir, 'dossier.json'), dossierBytes);
  process.stdout.write(
    `board ${boardRows.length} rows, watchlist ${dashboardData.watchlist} covered, ` +
      `excluded ${excludedCount}, token recorded ${tokenRecordedCount}\n`,
  );
}

try {
  main();
} catch (radarBuildError) {
  process.stderr.write(`radar build failed: ${String(radarBuildError)}\n`);
  process.exitCode = 1;
}
