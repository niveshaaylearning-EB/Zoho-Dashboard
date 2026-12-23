// Pricing & Offers → Price & Loyalty: what clients really pay, how much discount we give, who pays
// full price (and since when), and our loyal clients (2+ years with us). Worked out in the engine
// worker (dataEngine.getPricingLoyalty, query "pricingLoyalty") only when this section is opened.
import { memo, useMemo } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line,
} from 'recharts';
import ChartCard from '../components/ChartCard';
import SortableKPIGrid from '../components/SortableKPIGrid';
import FAQSection from '../components/FAQSection';
import TabDateFilter from '../components/TabDateFilter';
import { formatCurrency, formatCurrencyExact, formatExact } from '../dataEngine';
import { useEngineQuery } from '../engine/useEngineQuery';

const rupees = (v) => formatCurrencyExact(v || 0);
const short = (v) => formatCurrency(v || 0, true);
const pct = (v) => `${v ?? 0}%`;
const num = (v) => formatExact(v || 0);
const right = { textAlign: 'right' };
const axis = { fill: 'var(--text-muted)', fontSize: 10 };

const ChartTip = ({ active, payload, label, money }) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-default)', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>
      <div style={{ color: 'var(--text-secondary)', marginBottom: 4 }}>{label}</div>
      {payload.map((p, i) => (
        <div key={i} style={{ color: 'var(--text-primary)' }}>
          {p.name}: <b>{money ? rupees(p.value) : p.unit === '%' ? pct(p.value) : num(p.value)}</b>
        </div>
      ))}
    </div>
  );
};

function SectionHeading({ icon, title, subtitle, badge }) {
  return (
    <div className="section-heading" style={{ marginTop: '1.5rem' }}>
      <div><div className="section-title">{icon} {title}</div><div className="section-subtitle">{subtitle}</div></div>
      <div className="section-divider" />
      {badge && <div className="section-badge">{badge}</div>}
    </div>
  );
}

export default memo(function Tab27PriceLoyalty({ filters, setFilters, dataVersion }) {
  const onDateChange = (from, to) => setFilters(prev => ({ ...prev, dateFrom: from, dateTo: to }));
  const args = useMemo(() => ({ filters: filters || {} }), [filters]);
  const d = useEngineQuery('pricingLoyalty', args, dataVersion);
  const periodSet = !!(filters?.dateFrom || filters?.dateTo);

  if (!d) {
    return (
      <div>
        <TabDateFilter dateFrom={filters?.dateFrom} dateTo={filters?.dateTo} onChange={onDateChange} />
        <div className="empty-state"><span className="empty-state-icon">💰</span><div>Working out prices and loyalty…</div></div>
      </div>
    );
  }

  const { summary: s, fullPrice: f, loyalty: l, byBasket, byPlan, trend, topCodes } = d;
  const paymentsScope = periodSet ? 'payments in the selected period' : 'every paid cycle in the file';

  return (
    <div>
      <div className="section-heading">
        <div><div className="section-title">💰 Price &amp; Loyalty</div><div className="section-subtitle">What clients really pay, how much discount we give, who pays full price, and our loyal clients</div></div>
        <div className="section-divider" />
        <div className="section-badge">Pricing</div>
      </div>
      <TabDateFilter dateFrom={filters?.dateFrom} dateTo={filters?.dateTo} onChange={onDateChange} />

      {/* ── Discount and price ── */}
      <SortableKPIGrid storageKey="price-loyalty-money" cols="170px" cards={[
        { id: 'disc_given', label: 'Discount Given', value: short(s.discountGiven), icon: '💸', accent: 'var(--accent-orange)', small: true,
          sub: `${pct(s.discountPctOfList)} of list price`,
          tooltip: `Total discount across ${paymentsScope}: list price (Plan Amount) minus what was paid (Payment Amount). ${rupees(s.discountGiven)} off ${rupees(s.listValue)} of list price.` },
        { id: 'collected', label: 'Collected', value: short(s.collected), icon: '🏦', accent: 'var(--accent-green)', small: true,
          sub: `${num(s.payments)} payments`,
          tooltip: `Total actually paid (Payment Amount) across ${paymentsScope}: ${rupees(s.collected)}.` },
        { id: 'disc_share', label: 'Paid With a Discount', value: pct(s.discountedShare), icon: '🏷️', accent: 'var(--accent-gold)',
          sub: `${num(s.discountedPayments)} payments · avg ${rupees(s.avgDiscount)} off`,
          tooltip: 'Share of payments that paid less than the list price, and the average discount on those payments.' },
        { id: 'avg_paid', label: 'Avg Price Paid', value: rupees(s.avgPaid), icon: '🧾', accent: 'var(--accent-cyan)',
          sub: `per payment · list ${rupees(s.avgList)}`,
          tooltip: 'Average amount paid per payment (one plan purchase or renewal), against the average list price. Plans are 3 months, 6 months or 1 year, so see the monthly price for a like-for-like figure.' },
        { id: 'avg_month', label: 'Avg Monthly Price', value: rupees(s.avgMonthlyPaid), icon: '📅', accent: 'var(--accent-purple)',
          sub: `paid · list ${rupees(s.avgMonthlyList)}/month`,
          tooltip: 'What a payment works out to per month of subscription (paid ÷ months in the plan), averaged — the fairest way to compare 3-month, 6-month and 1-year plans.' },
      ]} />

      <div className="charts-grid charts-grid-2" style={{ marginBottom: '1rem' }}>
        <ChartCard title="Discount Given by Month" subtitle={periodSet ? 'Selected period' : 'Last 24 months'}
          tooltip="Total discount (list price minus paid) on the payments made in each month, by Subscription Start Date.">
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={trend}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-dim)" vertical={false} />
              <XAxis dataKey="month" tick={axis} />
              <YAxis tick={axis} tickFormatter={short} width={56} />
              <Tooltip content={<ChartTip money />} cursor={{ fill: 'var(--bg-hover)' }} />
              <Bar dataKey="discountGiven" name="Discount given" fill="var(--accent-orange)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Share Paying Full Price by Month" subtitle="Payments with no discount"
          tooltip="Of the payments made in each month, the share that paid the full list price.">
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={trend}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-dim)" vertical={false} />
              <XAxis dataKey="month" tick={axis} />
              <YAxis tick={axis} domain={[0, 100]} tickFormatter={v => `${v}%`} width={40} />
              <Tooltip content={<ChartTip />} />
              <Line type="monotone" dataKey="fullPriceShare" name="Paid full price" unit="%" stroke="var(--accent-green)" strokeWidth={2} dot={false} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <ChartCard title="Average Monthly Price Paid by Month" subtitle="Payment ÷ months in the plan, averaged over that month's payments" style={{ marginBottom: '1rem' }}
        tooltip="What each month's payments work out to per month of subscription, so 3-month, 6-month and 1-year plans compare fairly.">
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={trend}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-dim)" vertical={false} />
            <XAxis dataKey="month" tick={axis} />
            <YAxis tick={axis} tickFormatter={short} width={56} />
            <Tooltip content={<ChartTip money />} />
            <Line type="monotone" dataKey="avgMonthlyPaid" name="Avg monthly price paid" stroke="var(--accent-purple)" strokeWidth={2} dot={false} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Average Price by Basket" subtitle={`Discount and price per basket (${paymentsScope}), and today's active subscriptions`} style={{ marginBottom: '1rem' }}
        tooltip="Payments columns follow the Period filter; the active columns are today's active subscriptions (Subscribed, Grace Period, Subscribed User Cancelled) and their latest payment.">
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Basket</th><th style={right}>Payments</th><th style={right}>Discount given</th><th style={right}>% with discount</th>
                <th style={right}>Discount % of list</th><th style={right}>Avg paid</th><th style={right}>Avg / month</th>
                <th style={right}>Active subs</th><th style={right}>Active avg / month</th><th style={right}>Full price now</th>
                <th style={right}>Loyal subs</th><th style={right}>Loyal avg / month</th>
              </tr>
            </thead>
            <tbody>
              {byBasket.map(b => (
                <tr key={b.name}>
                  <td className="td-name">{b.name}</td>
                  <td style={right} className="td-num">{num(b.payments)}</td>
                  <td style={right} className="td-num">{rupees(b.discountGiven)}</td>
                  <td style={right} className="td-num">{pct(b.discountedShare)}</td>
                  <td style={right} className="td-num">{pct(b.discountPctOfList)}</td>
                  <td style={right} className="td-num">{rupees(b.avgPaid)}</td>
                  <td style={right} className="td-num">{rupees(b.avgMonthlyPaid)}</td>
                  <td style={right} className="td-num">{num(b.activeSubscriptions)}</td>
                  <td style={right} className="td-num">{rupees(b.activeAvgMonthly)}</td>
                  <td style={right} className="td-num">{num(b.fullPrice)} ({pct(b.fullPriceShare)})</td>
                  <td style={right} className="td-num">{num(b.loyalSubscriptions)}</td>
                  <td style={right} className="td-num">{rupees(b.loyalAvgMonthly)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ChartCard>

      <ChartCard title="Price by Basket and Plan" subtitle="3-month, 6-month and 1-year plans" style={{ marginBottom: '1rem' }}
        tooltip="For each plan: the price most often charged in the last 90 days (existing clients often renew at their older price), the average list price and the average actually paid.">
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Basket</th><th>Plan</th><th style={right}>Payments</th><th style={right}>Most common price (90 days)</th>
                <th style={right}>Avg list</th><th style={right}>Avg paid</th><th style={right}>Avg paid / month</th><th style={right}>% with discount</th>
              </tr>
            </thead>
            <tbody>
              {byPlan.map(p => (
                <tr key={`${p.basket}|${p.duration}`}>
                  <td className="td-name">{p.basket}</td>
                  <td>{p.duration}</td>
                  <td style={right} className="td-num">{num(p.payments)}</td>
                  <td style={right} className="td-num">{p.currentListPrice == null ? '—' : rupees(p.currentListPrice)}</td>
                  <td style={right} className="td-num">{rupees(p.avgList)}</td>
                  <td style={right} className="td-num">{rupees(p.avgPaid)}</td>
                  <td style={right} className="td-num">{p.avgMonthlyPaid == null ? '—' : rupees(p.avgMonthlyPaid)}</td>
                  <td style={right} className="td-num">{pct(p.discountedShare)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ChartCard>

      {/* ── Full price ── */}
      <SectionHeading icon="✅" title="Paying Full Price" subtitle="Today's active subscriptions whose latest payment had no discount" badge="Active now" />
      <SortableKPIGrid storageKey="price-loyalty-full" cols="170px" cards={[
        { id: 'full_subs', label: 'On Full Price', value: num(f.fullPriceSubscriptions), icon: '✅', accent: 'var(--accent-green)',
          sub: `${pct(f.fullPriceShare)} of ${num(f.activeSubscriptions)} active subs`,
          tooltip: 'Active subscriptions whose latest payment was the full list price (no discount).' },
        { id: 'full_inv', label: 'Investors All Full Price', value: num(f.fullPriceInvestors), icon: '👤', accent: 'var(--accent-cyan)',
          sub: `of ${num(f.activeInvestors)} active investors`,
          tooltip: 'Active investors (by PAN) paying full price on every basket they hold.' },
        { id: 'always_full', label: 'Always Paid Full Price', value: num(f.alwaysFull), icon: '💎', accent: 'var(--accent-purple)',
          sub: 'never had a discount on that basket',
          tooltip: 'Active subscriptions where every payment so far has been the full list price.' },
        { id: 'streak', label: 'Median Full-Price Run', value: `${f.medianStreakMonths} months`, icon: '⏱️', accent: 'var(--accent-gold)',
          sub: 'since the run of full-price payments began',
          tooltip: 'For subscriptions on full price now: how long ago their unbroken run of full-price payments began — the middle value.' },
        { id: 'full_vs_disc', label: 'Avg Monthly: Full vs Discount', value: rupees(f.avgMonthlyFull), icon: '⚖️', accent: 'var(--accent-teal)',
          sub: `vs ${rupees(f.avgMonthlyDiscounted)}/month on a discount`,
          tooltip: 'Average monthly price of active subscriptions on full price, against those whose latest payment had a discount.' },
      ]} />
      <div className="charts-grid charts-grid-2" style={{ marginBottom: '1rem' }}>
        <ChartCard title="Paying Full Price Since" subtitle="How long their unbroken run of full-price payments has lasted"
          tooltip="Active subscriptions on full price now, by how long ago their current run of full-price payments began.">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={f.since}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-dim)" vertical={false} />
              <XAxis dataKey="label" tick={axis} />
              <YAxis tick={axis} tickFormatter={v => formatExact(v)} width={56} />
              <Tooltip content={<ChartTip />} cursor={{ fill: 'var(--bg-hover)' }} />
              <Bar dataKey="subscriptions" name="Subscriptions" fill="var(--accent-green)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Full Price Since (Year)" subtitle="Year their current full-price run began"
          tooltip="Active subscriptions on full price now, by the year their unbroken run of full-price payments began.">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={f.sinceYear}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-dim)" vertical={false} />
              <XAxis dataKey="year" tick={axis} />
              <YAxis tick={axis} tickFormatter={v => formatExact(v)} width={56} />
              <Tooltip content={<ChartTip />} cursor={{ fill: 'var(--bg-hover)' }} />
              <Bar dataKey="subscriptions" name="Subscriptions" fill="var(--accent-cyan)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {/* ── Loyal clients ── */}
      <SectionHeading icon="🏅" title={`Loyal Clients (${l.years}+ Years With Us)`} subtitle="Active investors whose first subscription was more than two years ago" badge="Active now" />
      <SortableKPIGrid storageKey="price-loyalty-loyal" cols="170px" cards={[
        { id: 'loyal', label: 'Loyal Clients', value: num(l.loyal.investors), icon: '🏅', accent: 'var(--accent-gold)',
          sub: `${pct(l.loyalShare)} of active investors · ${num(l.loyal.subscriptions)} subs`,
          tooltip: `Active investors (by PAN) whose first subscription was ${l.years}+ years before the latest activity in the data.` },
        { id: 'loyal_month', label: 'Their Avg Monthly Price', value: rupees(l.loyal.avgMonthly), icon: '📅', accent: 'var(--accent-purple)',
          sub: `newer clients ${rupees(l.newer.avgMonthly)}/month`,
          tooltip: 'Average monthly price of the loyal clients\' active subscriptions (latest payment ÷ months in the plan), against clients with us under two years.' },
        { id: 'loyal_paid', label: 'Their Avg Price Paid', value: rupees(l.loyal.avgPaid), icon: '🧾', accent: 'var(--accent-cyan)',
          sub: `per payment · newer ${rupees(l.newer.avgPaid)}`,
          tooltip: 'Average latest payment of the loyal clients\' active subscriptions, against newer clients.' },
        { id: 'loyal_full', label: 'Loyal on Full Price', value: pct(l.loyal.fullPriceShare), icon: '✅', accent: 'var(--accent-green)',
          sub: `newer clients ${pct(l.newer.fullPriceShare)}`,
          tooltip: 'Share of the loyal clients\' active subscriptions whose latest payment was the full list price.' },
        { id: 'loyal_ltv', label: 'Avg Paid to Date', value: rupees(l.loyal.avgLifetimePaid), icon: '💎', accent: 'var(--accent-teal)',
          sub: `avg ${l.loyal.avgTenureYears} years with us`,
          tooltip: 'Everything a loyal client has paid us so far (all their paid cycles, all baskets), averaged.' },
      ]} />
      <ChartCard title="Clients by Time With Us" subtitle="Active investors by how long since their first subscription" style={{ marginBottom: '1rem' }}
        tooltip="Each active investor counted once (by PAN), by the time since their first subscription. Prices are their active subscriptions' latest payments.">
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>With us</th><th style={right}>Investors</th><th style={right}>Active subs</th><th style={right}>Avg / month</th>
                <th style={right}>Avg paid</th><th style={right}>On full price</th><th style={right}>Avg discount</th><th style={right}>Avg paid to date</th>
              </tr>
            </thead>
            <tbody>
              {l.tenure.map(t => (
                <tr key={t.label}>
                  <td className="td-name">{t.label}</td>
                  <td style={right} className="td-num">{num(t.investors)}</td>
                  <td style={right} className="td-num">{num(t.subscriptions)}</td>
                  <td style={right} className="td-num">{rupees(t.avgMonthly)}</td>
                  <td style={right} className="td-num">{rupees(t.avgPaid)}</td>
                  <td style={right} className="td-num">{pct(t.fullPriceShare)}</td>
                  <td style={right} className="td-num">{rupees(t.avgDiscount)}</td>
                  <td style={right} className="td-num">{rupees(t.avgLifetimePaid)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ChartCard>

      <ChartCard title="Where the Discount Went" subtitle={`Offer codes by discount given (${paymentsScope})`} style={{ marginBottom: '1rem' }}
        tooltip="The ten offer codes behind the most discount (list price minus paid), with how many payments used them.">
        <div className="data-table-wrap">
          <table className="data-table">
            <thead><tr><th>Offer code</th><th style={right}>Payments</th><th style={right}>Discount given</th><th style={right}>Avg per payment</th></tr></thead>
            <tbody>
              {topCodes.map(c => (
                <tr key={c.code}>
                  <td className="td-name">{c.code}</td>
                  <td style={right} className="td-num">{num(c.payments)}</td>
                  <td style={right} className="td-num">{rupees(c.discountGiven)}</td>
                  <td style={right} className="td-num">{rupees(c.payments ? c.discountGiven / c.payments : 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ChartCard>

      <FAQSection items={[
        { q: 'Where do these prices come from?',
          a: 'From paid cycles only (Plan Amount Payment Status = SUCCESS; private baskets left out). List price = Plan Amount, paid = Payment Amount, discount = list price minus paid. That equals the file\'s Offer Discount wherever it makes sense; in a couple of thousand old rows the file\'s Offer Discount is larger than the plan price itself, so the real difference is used.' },
        { q: 'Why a monthly price?',
          a: 'Plans are 3 months, 6 months or 1 year, so a payment alone isn\'t comparable. The monthly price is the payment divided by the months in the plan.' },
        { q: 'What does the Period filter change here?',
          a: 'The discount, price, basket-payment, plan and offer-code figures cover payments whose Subscription Start Date is in the period. Full price and loyal clients are always today\'s active subscriptions (Subscribed, Grace Period, Subscribed User Cancelled — never RENEWED), under the other filters.' },
        { q: 'Who counts as a loyal client?',
          a: 'An active investor (by PAN) whose first subscription is more than two years before the latest activity in the data.' },
        { q: 'What does "full price since" mean?',
          a: 'For a subscription on full price now, the start of its unbroken run of full-price payments — so one discounted renewal in between starts the clock again.' },
      ]} />
    </div>
  );
});
