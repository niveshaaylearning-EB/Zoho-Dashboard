// Every figure the dashboard shows, defined once — the same functions, called
// with the same arguments, as the original single-page computation (App.jsx's
// `derived` useMemo). The difference is WHEN they run: each figure is worked
// out only when a screen needs it, once per filter selection, inside the
// background worker (engine/worker.js), never on the page itself.
import {
  applyFilters, filterRawByDate, getMonthlyMovement, getCancellationMetrics,
  buildCohortData, getMigrationData, getAUMSummaryTimeline, getUnsubscriberAnalysis,
  getLTVData, getReactivationPipeline, getSummaryKPIs, getRetentionMetrics, buildPastPaidSubscriptions,
  getProductMetrics, buildRenewalFunnel, getRenewalByProduct, getDiscountSummary,
  getDiscountByDimension, getOfferCodeMetrics, getInvestorSegments, getBrokerMetrics,
  getAttributionMetrics, getGeographyMetrics, generateInsights, getMRRMetrics,
  getRevenueAtRisk, getChurnRiskScores, getRMPerformance, getRenewalCalendar,
  getOfferCodeROI, parseExcelDate, getUniqueFlowCounts,
} from '../dataEngine.js';

// ─── The Unsubscriber tab's table rows ────────────────────────────────────────
// Exactly the mapping the tab did itself (Tab03_Unsubscriber.jsx). Done here so
// the page receives ~40k short display rows instead of every full exit row plus
// two lookup tables (~40 MB less to hand over).
export function buildUnsubTableRows(unsub) {
  const { exits = [], pnlKey = 'Total PnL', bestPLLookup = {}, currentStatusLookup = {} } = unsub || {};
  return exits.map(r => {
    const email = String(r['Email']          || '').trim().toLowerCase();
    const scid  = String(r['Scid']           || '').trim();
    const pan   = String(r['PAN']            || '').trim().toUpperCase();
    const sc    = String(r['Smallcase Name'] || '').trim();
    const bk    = (email && scid) ? `${email}|||${scid}` : `${pan}|||${sc}`;
    return {
      name:          String(r['User Name']            || '').trim(),
      email,
      pan,
      product:       String(r['Smallcase Name']       || '').trim(),
      cycle:         Number(r['Cycle Number'])         || 0,
      exitDate:      parseExcelDate(r['Cycle End Date']),
      startDate:     parseExcelDate(r['First Subscription Date'] || r['Subscription Start Date']),
      broker:        String(r['Broker Name']           || '').trim(),
      state:         String(r['State']                 || '').trim(),
      plan:          Number(r['Plan Amount'])           || 0,
      reason:        String(r['Cancellation Reason']   || '').trim(),
      pnl:           Number(r[pnlKey]) || bestPLLookup[bk] || 0,
      currentStatus: currentStatusLookup[bk]           || 'Unsubscribed',
    };
  });
}

// The Unsubscriber result as the page gets it: everything the tab reads, with
// the full exit rows and lookups replaced by the finished table rows.
export function unsubForPage(unsub) {
  if (!unsub) return unsub;
  // eslint-disable-next-line no-unused-vars
  const { exits, bestPLLookup, currentStatusLookup, ...rest } = unsub;
  return { ...rest, tableRows: buildUnsubTableRows(unsub) };
}

// ─── Figure definitions ───────────────────────────────────────────────────────
// d.get(name) returns a figure for this filter selection, computing it (and
// whatever it is built from) the first time.
const COMPUTE = {
  filteredMaster:      d => applyFilters(d.master, d.filters),
  filteredRaw:         d => filterRawByDate(d.raw, d.filters),
  filteredPastPaid:    d => applyFilters(buildPastPaidSubscriptions(d.raw), d.filters),
  monthly:             d => getMonthlyMovement(d.get('filteredRaw')),
  cancellationMetrics: d => getCancellationMetrics(d.get('filteredRaw')),
  cohorts:             d => buildCohortData(d.raw, d.filters),
  migrationData:       d => getMigrationData(d.raw, d.filters),
  summaryData:         d => getAUMSummaryTimeline(d.raw, d.filters),
  unsubFull:           d => getUnsubscriberAnalysis(d.raw, d.filters),
  unsubData:           d => unsubForPage(d.get('unsubFull')),
  ltvData:             d => getLTVData(d.raw, d.get('filteredMaster')),
  reactivationPipeline: d => getReactivationPipeline(d.raw, d.filters),
  kpis:                d => getSummaryKPIs(d.get('filteredMaster'), d.get('filteredRaw'), d.get('filteredPastPaid')),
  retentionMetrics:    d => getRetentionMetrics(d.get('monthly')),
  products:            d => getProductMetrics(d.get('filteredMaster'), d.get('filteredRaw')),
  renewalFunnel:       d => buildRenewalFunnel(d.get('filteredMaster')),
  renewalByProduct:    d => getRenewalByProduct(d.get('filteredMaster')),
  discountSummary:     d => getDiscountSummary(d.get('filteredMaster')),
  discountByProduct:   d => getDiscountByDimension(d.get('filteredMaster'), 'Smallcase Name'),
  discountByBroker:    d => getDiscountByDimension(d.get('filteredMaster'), 'Broker Name'),
  discountByState:     d => getDiscountByDimension(d.get('filteredMaster'), 'State'),
  offerCodes:          d => getOfferCodeMetrics(d.get('filteredMaster')),
  investorSegments:    d => getInvestorSegments(d.get('filteredMaster')),
  brokerMetrics:       d => getBrokerMetrics(d.get('filteredMaster')),
  attributionMetrics:  d => getAttributionMetrics(d.get('filteredMaster')),
  geoMetrics:          d => getGeographyMetrics(d.get('filteredMaster')),
  insights:            d => generateInsights(d.get('filteredMaster'), d.get('monthly'), d.get('products'), d.get('brokerMetrics'), d.get('geoMetrics')),
  // Period-over-period: the immediately preceding window of the same length.
  prevKpis: d => {
    const { filters } = d;
    if (!(filters.dateFrom && filters.dateTo)) return null;
    const periodMs = filters.dateTo.getTime() - filters.dateFrom.getTime();
    const prevTo   = new Date(filters.dateFrom.getTime() - 1);
    const prevFrom = new Date(prevTo.getTime() - periodMs);
    const prevFilters = { ...filters, dateFrom: prevFrom, dateTo: prevTo };
    const prevRaw      = filterRawByDate(d.raw, prevFilters);
    const prevFiltered = applyFilters(d.master, prevFilters);
    return getSummaryKPIs(prevFiltered, prevRaw, applyFilters(buildPastPaidSubscriptions(d.raw), prevFilters));
  },
  mrrMetrics:          d => getMRRMetrics(d.get('filteredMaster'), d.get('filteredRaw')),
  // Forward-looking (next 90 days): dimension-filtered only, as before.
  revenueAtRisk:       d => getRevenueAtRisk(d.master, d.filters),
  churnRisk:           d => getChurnRiskScores(d.master, d.filters),
  rmPerformance:       d => getRMPerformance(d.get('filteredMaster'), d.get('filteredRaw')),
  renewalCalendar:     d => getRenewalCalendar(d.master, d.filters),
  offerCodeROI:        d => getOfferCodeROI(d.get('filteredMaster'), d.get('filteredRaw')),
};

// Figures the page can ask for (the rest are building blocks kept in the worker).
export const PAGE_FIELDS = Object.keys(COMPUTE).filter(k => !['filteredMaster', 'filteredRaw', 'filteredPastPaid', 'unsubFull'].includes(k));

export class DerivedSet {
  constructor(raw, master, filters) {
    this.raw = raw;
    this.master = master;
    this.filters = filters;
    this.values = new Map();
  }
  has(name) { return this.values.has(name); }
  get(name) {
    if (!this.values.has(name)) {
      const fn = COMPUTE[name];
      if (!fn) throw new Error(`Unknown figure: ${name}`);
      this.values.set(name, fn(this));
    }
    return this.values.get(name);
  }
}

// What each tab shows (its props, including its sub-tabs). The header and the
// ticker always need `kpis`.
export const HEADER_FIELDS = ['kpis'];
export const TAB_FIELDS = {
  exec:       ['kpis', 'prevKpis', 'monthly', 'retentionMetrics', 'products', 'insights', 'currentMaster'],
  aumsummary: ['summaryData', 'monthly', 'currentMaster', 'mrrMetrics'],
  unsub:      ['unsubData'],
  movement:   ['monthly', 'insights', 'currentMaster'],
  product:    ['products', 'insights', 'currentMaster'],
  retention:  ['cohorts', 'currentMaster', 'insights', 'cancellationMetrics'],
  renewal:    ['renewalFunnel', 'renewalByProduct', 'currentMaster', 'insights', 'revenueAtRisk', 'renewalCalendar'],
  discount:   ['discountSummary', 'discountByProduct', 'discountByBroker', 'discountByState', 'offerCodes', 'insights', 'currentMaster', 'offerCodeROI'],
  investor:   ['investorSegments', 'currentMaster', 'insights'],
  broker:     ['brokerMetrics', 'attributionMetrics', 'insights', 'currentMaster', 'rmPerformance'],
  geo:        ['geoMetrics', 'insights', 'currentMaster'],
  migration:  ['migrationData', 'currentMaster', 'insights'],
  insights:   ['insights', 'kpis', 'products', 'brokerMetrics', 'geoMetrics', 'monthly'],
  auditlog:   [],
  comparison: [],
  flow:       ['monthly', 'currentMaster'],
  ltv:        ['ltvData'],
  churnrisk:  ['churnRisk', 'reactivationPipeline'],
};

// ─── Filters across the worker boundary ───────────────────────────────────────
// Dates travel as Date objects (structured clone keeps them); the key is a
// stable string so the same selection always finds the same cached figures.
export function filterKey(filters) {
  const f = filters || {};
  const out = {};
  for (const k of Object.keys(f).sort()) {
    const v = f[k];
    if (v instanceof Date) out[k] = { d: v.getTime() };
    else if (v !== undefined) out[k] = v;
  }
  return JSON.stringify(out);
}

// ─── Comparison tab ───────────────────────────────────────────────────────────
// Moved here unchanged from Tab16_Comparison.jsx (computePeriod).
// allMonthly = getMonthlyMovement(rawData) computed once on the FULL dataset.
// Filtering that array to the period gives correct new/exits/closing counts
// because movements from ALL subscriptions (not just ones that started in range)
// are included. Using filterRawByDate + getMonthlyMovement would only count
// subscriptions that started in the period, making new === exits for any slice.
export function computePeriod(rawData, master, allMonthly, from, to) {
  const fromMonth = new Date(from.getFullYear(), from.getMonth(), 1).getTime();
  const toMonth   = new Date(to.getFullYear(),   to.getMonth(),   1).getTime();

  // Filter full monthly timeline to the period
  const monthly = allMonthly.filter(m => {
    const md = m.monthDate instanceof Date ? m.monthDate.getTime() : new Date(m.monthDate).getTime();
    return md >= fromMonth && md <= toMonth;
  });

  const newSubs     = monthly.reduce((s, m) => s + (m.new    || 0), 0);
  const exits       = monthly.reduce((s, m) => s + (m.exited || 0), 0);
  // Active at END of period = closing count of last month in range
  const activeAtEnd = monthly.length ? (monthly[monthly.length - 1].closing || 0) : 0;

  // Breakdown metrics (product/broker/geo/cancel) are based on subscriptions
  // that started during the period — gives correct product/broker mix analysis
  const filters     = { dateFrom: from, dateTo: to };
  const filteredRaw = filterRawByDate(rawData, filters);
  const filtered    = applyFilters(master, filters);
  const kpis        = getSummaryKPIs(filtered, filteredRaw);
  const products    = getProductMetrics(filtered, filteredRaw);
  const brokers     = getBrokerMetrics(filtered);
  const geo         = getGeographyMetrics(filtered);
  const cancel      = getCancellationMetrics(filteredRaw);
  const uniqueFlow  = getUniqueFlowCounts(rawData, from, to);

  return {
    kpis, monthly, products, brokers, geo, cancel,
    metrics: {
      newSubs,
      uniqueNewSubs:       uniqueFlow.uniqueNewSubs,
      exits,
      uniqueExits:         uniqueFlow.uniqueExits,
      netGrowth:           newSubs - exits,
      netUnique:           uniqueFlow.netUnique,
      activeSubscribers:   activeAtEnd,
      uniqueInvestors:     kpis.totalSignupsEver,
      retentionRate:       kpis.retentionRate,
      renewalRate:         kpis.renewalRate,
      avgPlanAmount:       kpis.avgPlanAmount,
      discountPenetration: kpis.discountPenetration,
      totalAUM:            kpis.totalAUM,
      avgNetworth:         kpis.avgNetworth,
      avgPL:               kpis.avgPL,
    },
  };
}
