/* Token Radar dashboard: renders window.RADAR with no network. Views are
   chosen by query (?view=board|detail|coverage|live|method) so each screenshot
   shows the view it names. */
(function () {
  var R = window.RADAR;
  var app = document.getElementById('app');
  var params = new URLSearchParams(location.search);
  document.getElementById('asof').textContent = R.as_of;
  app.setAttribute('aria-busy', 'false');

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function range(lo, hi) { return money(lo) + ' – ' + money(hi); }
  function pct(x) { return x == null ? '—' : (x * 100).toFixed(1) + '%'; }
  function grow(x) {
    if (x == null) return '<span class="dim">n/a</span>';
    var c = x > 0 ? 'good' : x < 0 ? 'bad' : 'mut';
    return '<span class="' + c + '">' + (x > 0 ? '+' : '') + x.toFixed(1) + '%</span>';
  }
  function slugLink(slug, label) { return '<a href="?view=detail&slug=' + encodeURIComponent(slug) + '" style="color:inherit">' + label + '</a>'; }

  var TABS = [['board', 'Board'], ['coverage', 'Coverage · 758'], ['live', 'Live tokens'], ['method', 'Method & validation']];
  var view = params.get('view') || 'board';
  if (['board', 'detail', 'coverage', 'live', 'method'].indexOf(view) < 0) view = 'board';
  document.getElementById('tabs').innerHTML = TABS.map(function (t) {
    return '<button data-v="' + t[0] + '" class="' + (view === t[0] || (view === 'detail' && t[0] === 'board') ? 'on' : '') + '">' + t[1] + '</button>';
  }).join('');
  Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
    b.addEventListener('click', function () { location.search = '?view=' + b.getAttribute('data-v'); });
  });

  function strip() {
    var v = R.validation;
    return '<div class="strip">'
      + '<div class="card"><h3>Board</h3><div class="big">' + R.board_size + ' rows</div><div class="small">' + R.watchlist_size + ' watchlist + ' + R.early_size + ' early · floor ' + money(R.floor_usd) + '</div></div>'
      + '<div class="card"><h3>Top implied value</h3><div class="big">' + money(R.rows[0].implied_value_usd) + '</div><div class="small">' + esc(R.rows[0].name) + ' · rank 1 of ' + R.board_size + '</div></div>'
      + '<div class="card honest"><h3>Honest validation</h3><div class="big">R² ' + v.held_out_r2_mean + ' held-out</div><div class="small">mean of 4 seeds [' + v.held_out_r2_seeds.join(', ') + '] · walk-forward ' + v.walk_forward_r2 + ' · LOOCV ' + v.loocv_r2 + '</div></div>'
      + '<div class="card"><h3>80% conformal range</h3><div class="big">×' + Math.round(Math.pow(10, 2 * v.conformal_q_dex)) + ' wide</div><div class="small">coverage ' + v.conformal_coverage + ' on held-out peers (n=' + v.conformal_n + ') · q ' + v.conformal_q_dex + ' dex</div></div>'
      + '</div>'
      + '<p class="note"><b>Read this first.</b> The peer fit is weak: on this snapshot it explains little of a token\'s market cap beyond TVL, so every value below carries a wide honest range and a token-odds discount. Ranks are a peer-calibrated ordering, not a forecast of whether or when a token launches. Farm verdicts are costed in dollars per hour under stated airdrop scenarios — the break-even line is what the farm must pay to cover its own gas.</p>';
  }

  var sortKey = params.get('sort') || 'rank';
  var state = {
    q: params.get('q') || '',
    cat: params.get('category') || '',
    chain: params.get('chain') || '',
    watch: params.get('watchlist') === '1',
    sort: sortKey
  };
  function filteredRows() {
    var rows = R.rows.filter(function (r) {
      if (state.watch && R.coverage.rows.find(function (c) { return c.slug === r.slug; }).reason !== 'On the watchlist') return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(state.q.toLowerCase()) < 0) return false;
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      implied: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      growth: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      odds: function (a, b) { return b.token_odds - a.token_odds; },
      hourly: function (a, b) { return b.farm.usd_per_hour_500 - a.farm.usd_per_hour_500; }
    }[state.sort] || function (a, b) { return a.rank - b.rank; };
    return rows.slice().sort(by);
  }
  function watchlistSet() {
    var s = {};
    R.coverage.rows.forEach(function (c) { if (c.reason === 'On the watchlist') s[c.slug] = true; });
    return s;
  }
  function boardView() {
    var wl = watchlistSet();
    var cats = [...new Set(R.rows.map(function (r) { return r.category || '(none)'; }))].sort();
    var chains = [...new Set(R.rows.flatMap(function (r) { return r.chains; }))].sort();
    var rows = filteredRows();
    var h = strip()
      + '<h2 class="sec">Ranked board — ' + rows.length + ' of ' + R.board_size + ' rows</h2>'
      + '<div class="controls">'
      + '<input id="q" type="search" placeholder="Search name or slug…" value="' + esc(state.q) + '">'
      + '<select id="cat"><option value="">All categories</option>' + cats.map(function (c) { return '<option' + (state.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>'
      + '<select id="chain"><option value="">All chains</option>' + chains.map(function (c) { return '<option' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>'
      + '<label><input id="watch" type="checkbox"' + (state.watch ? ' checked' : '') + '> Watchlist only</label>'
      + '<select id="sort">' + [['rank', 'Sort: rank'], ['implied', 'Sort: implied value'], ['tvl', 'Sort: TVL'], ['growth', 'Sort: 7-day growth'], ['odds', 'Sort: token odds'], ['hourly', 'Sort: $/hour @ $500']].map(function (o) { return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'
      + '</div>'
      + '<table><thead><tr><th>#</th><th>Protocol</th><th>Category</th><th>Chains</th><th class="num">TVL</th><th class="num">7d</th><th class="num">Age</th><th class="num">P(token)</th><th class="num">Pred. mcap</th><th class="num">Implied value</th><th class="num">80% range</th><th class="num">$/hr @ $500</th><th class="num">Min capital</th></tr></thead><tbody>'
      + rows.map(function (r) {
        return '<tr class="row" data-slug="' + esc(r.slug) + '"><td class="rank">' + r.rank + '</td>'
          + '<td><span class="name">' + esc(r.name) + '</span> ' + (wl[r.slug] ? '<span class="pill watch">watchlist</span>' : '') + (r.flag ? '<span class="pill" title="Records no token, but matches the house rule\'s wrapped / staked / bridged / CEX / versioned test">' + r.flag + '</span>' : '') + '<br><span class="dim mono">' + esc(r.slug) + '</span></td>'
          + '<td class="cat">' + esc(r.category || '—') + '</td><td class="cat">' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>'
          + '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + grow(r.change_7d) + '</td>'
          + '<td class="num">' + (r.age_days == null ? '—' : r.age_days + 'd') + '</td>'
          + '<td class="num">' + pct(r.token_odds) + '</td><td class="num">' + money(r.pred_mcap_usd) + '</td>'
          + '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td><td class="num mut">' + range(r.value_lo_usd, r.value_hi_usd) + '</td>'
          + '<td class="num">' + (r.farm.usd_per_hour_500 >= 0 ? '$' : '−$') + Math.abs(r.farm.usd_per_hour_500).toFixed(0) + '</td>'
          + '<td class="num">$' + r.farm.capital_usd + '</td></tr>';
      }).join('')
      + '</tbody></table>'
      + '<p class="small mut">Implied value = token odds × predicted market cap (peer-fitted ridge, category-calibrated, capped at 10× TVL). Click a row for its detail view, farm plan and costed verdict.</p>';
    app.innerHTML = h;
    document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value; });
    document.getElementById('q').addEventListener('change', reload);
    document.getElementById('cat').addEventListener('change', function (e) { state.cat = e.target.value; reload(); });
    document.getElementById('chain').addEventListener('change', function (e) { state.chain = e.target.value; reload(); });
    document.getElementById('watch').addEventListener('change', function (e) { state.watch = e.target.checked; reload(); });
    document.getElementById('sort').addEventListener('change', function (e) { state.sort = e.target.value; reload(); });
    Array.prototype.forEach.call(document.querySelectorAll('tr.row'), function (tr) {
      tr.addEventListener('click', function () { location.search = '?view=detail&slug=' + encodeURIComponent(tr.getAttribute('data-slug')); });
    });
    function reload() {
      var p = new URLSearchParams();
      p.set('view', 'board');
      if (state.q) p.set('q', state.q);
      if (state.cat) p.set('category', state.cat);
      if (state.chain) p.set('chain', state.chain);
      if (state.watch) p.set('watchlist', '1');
      if (state.sort !== 'rank') p.set('sort', state.sort);
      location.search = '?' + p.toString();
    }
  }
  function detailView() {
    var slug = params.get('slug') || (R.rows[0] && R.rows[0].slug);
    var r = R.rows.find(function (x) { return x.slug === slug; });
    if (!r) { app.innerHTML = '<p>Protocol not found: ' + esc(slug) + '</p>'; return; }
    var cov = R.coverage.rows.find(function (c) { return c.slug === r.slug; });
    var band = R.odds_bands.find(function (b) { return Math.log10(Math.max(1, r.tvl_usd)) >= b.lo && Math.log10(Math.max(1, r.tvl_usd)) < b.hi; });
    var f = r.farm;
    var h = strip()
      + '<p><a href="?view=board" style="color:var(--acc2)">← Back to the board</a></p>'
      + '<div class="detail"><div class="card"><h2>#' + r.rank + ' ' + esc(r.name) + '</h2>'
      + '<p class="mut">' + esc(r.slug) + ' · ' + esc(r.category || 'no category') + ' · ' + esc(r.chains.join(', ')) + ' · ' + esc(cov ? cov.reason : '') + '</p>'
      + (r.flag ? '<p class="note"><b>Flagged: ' + esc(r.flag) + '.</b> This protocol records no token, but it matches the house rule\'s wrapped / staked / bridged / CEX / versioned test — it is a product of a token that already trades, or a pool of another protocol. Its “launch value” is the value of its own token, if it ever issues one, and is weaker evidence than a clean pre-token protocol at the same rank.</p>' : '')
      + '<dl class="kv">'
      + '<dt>Implied value</dt><dd><b>' + money(r.implied_value_usd) + '</b></dd>'
      + '<dt>80% range</dt><dd>' + range(r.value_lo_usd, r.value_hi_usd) + '</dd>'
      + '<dt>Token odds</dt><dd>' + pct(r.token_odds) + ' — ' + band.with_token + ' of ' + band.n + ' protocols in its TVL band record a token</dd>'
      + '<dt>Predicted mcap</dt><dd>' + money(r.pred_mcap_usd) + (r.pred_mcap_usd >= 10 * r.tvl_usd - 1 ? ' (capped at 10× TVL)' : ' (10× TVL cap ' + money(10 * r.tvl_usd) + ')') + '</dd>'
      + '<dt>TVL</dt><dd>' + money(r.tvl_usd) + '</dd>'
      + '<dt>7-day growth</dt><dd>' + (r.change_7d == null ? 'not reported' : r.change_7d.toFixed(1) + '%') + '</dd>'
      + '<dt>Age</dt><dd>' + (r.age_days == null ? 'unknown' : r.age_days + ' days since ' + esc(r.listed_at)) + '</dd>'
      + '</dl>'
      + '<h2 class="sec">Farm verdict — costed</h2>'
      + '<dl class="kv">'
      + '<dt>Minimum capital</dt><dd>$' + f.capital_usd + '</dd>'
      + '<dt>Gas, whole plan</dt><dd>$' + f.gas_usd.toFixed(2) + ' (8 transactions, planning estimate)</dd>'
      + '<dt>Active time</dt><dd>' + f.active_minutes + ' minutes over a ' + f.hold_days + '-day hold</dd>'
      + '<dt>Break-even airdrop</dt><dd>$' + f.break_even_usd.toFixed(2) + ' — below this the farm loses money</dd>'
      + '<dt>Net $/hour at $100</dt><dd>$' + f.usd_per_hour_100.toFixed(2) + '</dd>'
      + '<dt>Net $/hour at $500</dt><dd>$' + f.usd_per_hour_500.toFixed(2) + '</dd>'
      + '<dt>Net $/hour at $2,000</dt><dd>$' + f.usd_per_hour_2000.toFixed(2) + '</dd>'
      + '</dl>'
      + '<p class="small mut">Scenarios are what-ifs, not promises: a $0 airdrop loses the $' + f.gas_usd.toFixed(2) + ' of gas. The verdict sizes the farm to the minimum viable capital for this protocol\'s TVL band.</p>'
      + '</div><div class="card"><h2 class="sec">Farm plan — six steps</h2><ol class="steps" id="steps"></ol>'
      + '<p class="small mut">Steps are generated from this protocol\'s own record (category, chain, TVL, age). Never pay to claim an airdrop; claim only from the protocol\'s own published link.</p></div></div>';
    app.innerHTML = h;
    document.getElementById('steps').innerHTML = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
  }
  function coverageView() {
    var c = R.coverage;
    var f = params.get('disp') || '';
    var rows = c.rows.filter(function (x) { return !f || x.disposition === f; });
    var disps = [...new Set(c.rows.map(function (x) { return x.disposition; }))];
    app.innerHTML = strip()
      + '<h2 class="sec">Coverage — all ' + c.total + ' protocols in the snapshot, accounted for</h2>'
      + '<div class="strip">'
      + '<div class="card"><h3>Ranked on the board</h3><div class="big">' + c.ranked + '</div><div class="small">' + R.watchlist_size + ' watchlist + ' + R.early_size + ' early</div></div>'
      + '<div class="card"><h3>Already has a token</h3><div class="big">' + c.has_token + '</div><div class="small">shown at market value in Live tokens</div></div>'
      + '<div class="card"><h3>Above floor, excluded</h3><div class="big">' + c.above_floor_excluded + '</div><div class="small">house rule: wrapped, staked, bridged, versioned, exchange-named</div></div>'
      + '<div class="card"><h3>Below floor, not ranked</h3><div class="big">' + c.below_floor_not_ranked + '</div><div class="small">not rankable, or outside the top 206 early rows</div></div>'
      + '</div>'
      + '<div class="controls"><select id="disp"><option value="">All dispositions</option>' + disps.map(function (d) { return '<option' + (f === d ? ' selected' : '') + '>' + esc(d) + '</option>'; }).join('') + '</select><span class="mut small">' + rows.length + ' shown</span></div>'
      + '<table class="plain"><thead><tr><th>Protocol</th><th>Disposition</th><th>Why</th></tr></thead><tbody>'
      + rows.map(function (x) {
        var ranked = R.rows.find(function (r) { return r.slug === x.slug; });
        return '<tr><td>' + (ranked ? slugLink(x.slug, '<span class="name">' + esc(x.name) + '</span>') : '<span class="name">' + esc(x.name) + '</span>') + ' <span class="dim mono">' + esc(x.slug) + '</span></td><td>' + esc(x.disposition) + '</td><td class="mut">' + esc(x.reason) + '</td></tr>';
      }).join('') + '</tbody></table>';
    document.getElementById('disp').addEventListener('change', function (e) {
      location.search = '?view=coverage' + (e.target.value ? '&disp=' + encodeURIComponent(e.target.value) : '');
    });
  }
  function liveView() {
    app.innerHTML = strip()
      + '<h2 class="sec">Live tokens — the market\'s own values, kept apart from the ranked board</h2>'
      + '<p class="mut">These ' + R.live.length + ' protocols already record a token, so the board shows their market cap as DefiLlama records it — never a model\'s guess, and never mixed into the pre-token ranking.</p>'
      + '<table class="plain"><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap / TVL</th><th class="num">7d</th></tr></thead><tbody>'
      + R.live.map(function (p) {
        return '<tr><td><span class="name">' + esc(p.name) + '</span> <span class="dim mono">' + esc(p.slug) + '</span></td><td class="cat">' + esc(p.category || '—') + '</td><td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + money(p.mcap_usd) + '</td><td class="num">' + (p.mcap_usd == null ? '—' : (p.mcap_usd / p.tvl_usd).toFixed(2) + '×') + '</td><td class="num">' + grow(p.change_7d) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }
  function methodView() {
    var v = R.validation;
    app.innerHTML = strip()
      + '<h2 class="sec">How the value is built</h2>'
      + '<div class="grid2"><div class="card"><h3>The model</h3><p>Ridge regression (alpha ' + R.ridge_alpha + ', picked by 5-fold CV) on log10 market cap, fitted on the ' + v.peers + ' protocols that record a token. Features, all from the snapshot: log10 TVL, seven-day growth clamped to −60…+120%, log10 age in days, log10 chain count. Target winsorised at the 1st/99th percentiles. Each category then gets a shrunk adjustment from its peers\' median residual (capped at ±0.5 dex). Predicted market cap is capped at ' + R.mcap_tvl_cap + '× TVL — only 5% of peers sit above that (p95 ' + v.mcap_tvl_p95 + '×, median ' + v.mcap_tvl_median + '×).</p>'
      + '<p>Token odds come from the peers\' record, not from a hunch: the share of protocols in the same TVL band that record a token, shrunk toward the global rate. Implied value = odds × predicted market cap.</p></div>'
      + '<div class="card"><h3>Validation — the honest numbers</h3><dl class="kv">'
      + '<dt>Held-out R² (mean, 4 seeds)</dt><dd>' + v.held_out_r2_mean + ' [' + v.held_out_r2_seeds.join(', ') + ']</dd>'
      + '<dt>Held-out Spearman (mean)</dt><dd>' + v.held_out_spearman_mean + '</dd>'
      + '<dt>Walk-forward R²</dt><dd>' + v.walk_forward_r2 + ' (trained on protocols listed before 2025)</dd>'
      + '<dt>LOOCV R²</dt><dd>' + v.loocv_r2 + '</dd>'
      + '<dt>5-fold CV R²</dt><dd>' + v.cv5_r2 + '</dd>'
      + '<dt>Conformal 80% coverage</dt><dd>' + v.conformal_coverage + ' (n=' + v.conformal_n + ', q=' + v.conformal_q_dex + ' dex)</dd>'
      + '</dl><p class="small mut">The fit is weak and the walk-forward is negative: a protocol listed after 2025 does not behave like the older peers. That is why every value carries an 80% range about ×' + Math.round(Math.pow(10, 2 * v.conformal_q_dex)) + ' wide, and why the board is an ordering, not a forecast.</p></div></div>'
      + '<h2 class="sec">Token odds by TVL band — from the peers\' record</h2>'
      + '<table class="plain"><thead><tr><th>log10 TVL band</th><th class="num">Protocols</th><th class="num">With token</th><th class="num">Odds used</th></tr></thead><tbody>'
      + R.odds_bands.map(function (b) { return '<tr><td class="mono">' + b.lo + ' – ' + b.hi + '</td><td class="num">' + b.n + '</td><td class="num">' + b.with_token + '</td><td class="num">' + pct(b.odds) + '</td></tr>'; }).join('')
      + '</tbody></table>'
      + '<h2 class="sec">Category calibration — shrunk median residual (dex)</h2>'
      + '<table class="plain"><thead><tr><th>Category</th><th class="num">Peer protocols</th><th class="num">Median mcap / TVL</th><th class="num">Adjustment</th></tr></thead><tbody>'
      + R.categories.map(function (c) { return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.peers + '</td><td class="num">' + c.median_mcap_tvl.toFixed(2) + '×</td><td class="num">' + (c.adj_dex > 0 ? '+' : '') + c.adj_dex.toFixed(3) + '</td></tr>'; }).join('')
      + '</tbody></table>'
      + '<p class="small mut">A positive adjustment means the category\'s tokens trade above what TVL, growth, age and chains predict; negative means below. Small categories are shrunk hard toward zero, so a three-protocol category cannot steer the board.</p>';
  }
  if (view === 'board') boardView();
  else if (view === 'detail') detailView();
  else if (view === 'coverage') coverageView();
  else if (view === 'live') liveView();
  else methodView();
})();
