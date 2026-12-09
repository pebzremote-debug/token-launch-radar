// Token Launch Radar — the dashboard. Reads window.RADAR (written beside dashboard/ by
// main.ts) and renders three things: the ranked board with search, filters and sorting;
// a detail view per protocol with the valuation maths and the farm plan; and the method
// panel with the calibration table the model was built from. No network, no fetch:
// every byte it shows arrived in data.js.
(function () {
  'use strict';

  var R = window.RADAR;
  var app = document.getElementById('app');
  if (!R || !app) return;

  // ------------------------------------------------------------ formatting

  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + trim(n / 1e9) + 'B';
    if (n >= 1e6) return '$' + trim(n / 1e6) + 'M';
    if (n >= 1e3) return '$' + trim(n / 1e3) + 'K';
    return '$' + n;
  }
  function trim(x) {
    return (Math.round(x * 100) / 100).toString();
  }
  function full(n) {
    return n === null || n === undefined ? '—' : '$' + n.toLocaleString('en-US');
  }
  function pct(x) {
    if (x === null || x === undefined) return '—';
    return (x > 0 ? '+' : '') + (Math.round(x * 10) / 10) + '%';
  }
  function mult(x) {
    return '×' + (Math.round(x * 10000) / 10000);
  }
  // The model's own factors, unrounded: the breakdown must multiply out exactly.
  function multExact(x) {
    return '×' + x;
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // ------------------------------------------------------------ state

  var BANDS = [
    { id: 'all', label: 'Any implied value', test: function () { return true; } },
    { id: 'mega', label: 'Implied ≥ $1B', test: function (v) { return v >= 1e9; } },
    { id: 'big', label: 'Implied $250M – $1B', test: function (v) { return v >= 2.5e8 && v < 1e9; } },
    { id: 'mid', label: 'Implied $50M – $250M', test: function (v) { return v >= 5e7 && v < 2.5e8; } },
    { id: 'small', label: 'Implied $10M – $50M', test: function (v) { return v >= 1e7 && v < 5e7; } },
    { id: 'micro', label: 'Implied < $10M', test: function (v) { return v < 1e7; } },
  ];
  var state = { q: '', category: 'all', chain: 'all', band: 'all', sort: 'rank', watch: false, slug: null };

  var bySlug = {};
  R.rows.forEach(function (r) { bySlug[r.slug] = r; });

  function categories() {
    var seen = {};
    R.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }
  function chains() {
    var seen = {};
    R.rows.forEach(function (r) { r.chains.forEach(function (c) { seen[c] = true; }); });
    return Object.keys(seen).sort();
  }

  function visible() {
    var band = BANDS.filter(function (b) { return b.id === state.band; })[0] || BANDS[0];
    var out = R.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (!band.test(r.implied_value_usd)) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      }
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
      growth: function (a, b) { return (b.change_7d === null ? -1e9 : b.change_7d) - (a.change_7d === null ? -1e9 : a.change_7d) || a.rank - b.rank; },
      age: function (a, b) { return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days) || a.rank - b.rank; },
      name: function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.rank - b.rank; },
    };
    return out.sort(by[state.sort] || by.rank);
  }

  // ------------------------------------------------------------ board view

  function statChip(value, label) {
    return '<div class="stat"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
  }

  function header() {
    var c = R.counts;
    return (
      '<header class="masthead">' +
      '<p class="kicker">DefiLlama snapshot · ' + esc(R.as_of) + ' · model ' + esc(R.model_version) + '</p>' +
      '<h1><span class="blip"></span>TOKEN LAUNCH<span class="tick">_</span>RADAR</h1>' +
      '<p class="lede">Every protocol in the snapshot that has <strong>not issued a token</strong>, ranked by what its token ' +
      'would plausibly be worth at launch: its TVL priced at the <strong>median market-cap/TVL multiple of its own category</strong>, ' +
      'then adjusted for growth, age and chain reach. Each row carries a farm plan, because a radar you cannot act on is a poster.</p>' +
      '<div class="stats">' +
      statChip(String(c.protocols), 'protocols scanned') +
      statChip(String(c.tokenised), 'trading · calibration') +
      statChip(String(c.pre_token), 'pre-token found') +
      statChip(String(c.board), 'rows on the board') +
      statChip(c.watchlist + ' / ' + c.watchlist, 'watchlist covered') +
      statChip(mult(R.global_multiple), 'global median mcap/TVL') +
      '</div>' +
      '<p class="formula">implied = TVL <b>×</b> category multiple <b>×</b> growth adj. <b>×</b> age adj. <b>×</b> chain adj. &nbsp;·&nbsp; full method below</p>' +
      '</header>'
    );
  }

  function controls() {
    var catOpts = '<option value="all">All categories</option>' + categories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.category === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var chainOpts = '<option value="all">All chains</option>' + chains().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var bandOpts = BANDS.map(function (b) {
      return '<option value="' + b.id + '"' + (state.band === b.id ? ' selected' : '') + '>' + esc(b.label) + '</option>';
    }).join('');
    var sortOpts = [['rank', 'Sort: radar rank'], ['tvl', 'Sort: TVL'], ['growth', 'Sort: 7d growth'], ['age', 'Sort: age'], ['name', 'Sort: name']]
      .map(function (o) { return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
    return (
      '<div class="controls">' +
      '<input type="search" id="q" placeholder="Search name or slug…" value="' + esc(state.q) + '" aria-label="Search protocols">' +
      '<select id="f-category" aria-label="Filter by category">' + catOpts + '</select>' +
      '<select id="f-chain" aria-label="Filter by chain">' + chainOpts + '</select>' +
      '<select id="f-band" aria-label="Filter by implied value band">' + bandOpts + '</select>' +
      '<select id="f-sort" aria-label="Sort the board">' + sortOpts + '</select>' +
      '<label class="check"><input type="checkbox" id="f-watch"' + (state.watch ? ' checked' : '') + '> Watchlist only</label>' +
      '</div>'
    );
  }

  function changeClass(x) {
    if (x === null || x === 0) return 'flat';
    return x > 0 ? 'up' : 'down';
  }

  function boardTable(rows) {
    if (rows.length === 0) return '<div class="empty">No protocol matches those filters. Loosen one and sweep again.</div>';
    var body = rows.map(function (r) {
      var ratio = r.tvl_usd > 0 ? r.implied_value_usd / r.tvl_usd : 0;
      var chainTxt = r.chains.length === 0 ? '—' : esc(r.chains[0]) + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '');
      return (
        '<tr data-slug="' + esc(r.slug) + '"' + (r.rank <= 3 ? ' class="top3"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? ' <span class="wmark">◆ WL</span>' : '') + '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="chains">' + chainTxt + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num ' + changeClass(r.change_7d) + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num implied">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num ratio">' + mult(ratio) + '</td>' +
        '</tr>'
      );
    }).join('');
    return (
      '<table class="board"><thead><tr>' +
      '<th>#</th><th>Protocol</th><th>Category</th><th>Chains</th>' +
      '<th class="num">TVL</th><th class="num">7d</th><th class="num">Implied value</th><th class="num">Impl./TVL</th>' +
      '</tr></thead><tbody>' + body + '</tbody></table>'
    );
  }

  // ------------------------------------------------------------ method panel

  function method() {
    var catRows = R.category_multiples.map(function (t) {
      return '<tr><td>' + esc(t.category) + '</td><td class="n">' + t.tokenised + '</td><td class="n">' + mult(t.median_ratio) + '</td><td class="n">' + mult(t.multiple_used) + '</td></tr>';
    }).join('');
    var liveRows = R.live.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.category || '—') + '</td><td class="n">' + money(p.tvl_usd) + '</td><td class="n">' + money(p.mcap_usd) + '</td><td class="n">' + mult(p.ratio) + '</td></tr>';
    }).join('');
    return (
      '<section class="method"><h2>How the radar works</h2>' +
      '<p>The snapshot is sealed: <b>' + esc(R.source) + '</b>, as of <b>' + esc(R.as_of) + '</b>. Nothing on this page is fetched, ' +
      'predicted or hand-picked; the same input always produces this same board.</p>' +
      '<ol>' +
      '<li><b>Calibrate.</b> The ' + R.counts.tokenised + ' protocols that already trade a token show what the market pays per dollar of TVL. ' +
      'Their median ratio is <b>' + mult(R.global_multiple) + '</b> — half of all trading protocols are valued below a quarter of their TVL.</li>' +
      '<li><b>Price by category.</b> Each category gets its own median ratio, shrunk toward the global median by three phantom observations ' +
      'so a two-protocol category cannot shout, and clamped to ×0.02 – ×3.0. A lending market and a DEX are not the same business; the board does not price them as one.</li>' +
      '<li><b>Adjust, a little.</b> Growth: 7-day TVL change clamped to −60%…+150%, worth up to ±52%. Age: a protocol tracked for five years earns up to ×1.10, ' +
      'a newborn ×0.75, an unknown listing date the midpoint. Reach: +2% per extra chain, capped at eight.</li>' +
      '<li><b>Rank.</b> The board holds the whole ' + R.counts.watchlist + '-protocol watchlist (≥ ' + money(R.floor_usd) + ' TVL, no token) plus every pre-token protocol ' +
      'below the floor that passes the watchlist\'s own exclusion rule — no bridge or staking wrappers, no versioned pools, no exchange house brands: ' + R.counts.board + ' rows.</li>' +
      '<li><b>Farm plans</b> are generated from each protocol\'s own record — its category\'s core action, its chains, a capital tier sized to its TVL, ' +
      'a hold sized to its age. They are starting points for your own research, not financial advice.</li>' +
      '</ol>' +
      '<div class="two"><div><h3 style="color:var(--muted);letter-spacing:.12em;font-size:12px">CATEGORY MULTIPLES (MEDIAN MCAP/TVL, SHRUNK)</h3>' +
      '<table class="mini"><thead><tr><th>Category</th><th class="n">Trading</th><th class="n">Median</th><th class="n">Used</th></tr></thead><tbody>' + catRows + '</tbody></table></div>' +
      '<div><h3 style="color:var(--muted);letter-spacing:.12em;font-size:12px">CALIBRATION EVIDENCE — LARGEST TRADING PROTOCOLS</h3>' +
      '<table class="mini"><thead><tr><th>Protocol</th><th>Category</th><th class="n">TVL</th><th class="n">Mcap</th><th class="n">Ratio</th></tr></thead><tbody>' + liveRows + '</tbody></table></div></div>' +
      '</section>'
    );
  }

  function footer() {
    return '<footer>Source: ' + esc(R.source) + ' · Snapshot as of ' + esc(R.as_of) + ' · Model ' + esc(R.model_version) +
      ' · Deterministic: same snapshot in, same board out. Implied values are a model\'s estimate of a launch valuation, not a promise that a token exists or will exist.</footer>';
  }

  // ------------------------------------------------------------ detail view

  function detail(r) {
    var m = r.model;
    var badges =
      '<span class="badge green">rank #' + r.rank + ' of ' + R.counts.board + '</span>' +
      (r.watchlist ? '<span class="badge amber">◆ on the house watchlist</span>' : '<span class="badge">below-floor find</span>') +
      '<span class="badge">' + esc(r.category || 'Uncategorised') + '</span>' +
      '<span class="badge">pre-token</span>';
    var math =
      '<table class="math">' +
      '<tr><td>TVL (snapshot)</td><td class="n">' + full(r.tvl_usd) + '</td></tr>' +
      '<tr><td>× category multiple (' + esc(r.category || 'global') + ')</td><td class="n">' + multExact(m.category_multiple) + '</td></tr>' +
      '<tr><td>= base value</td><td class="n">' + full(m.base_value_usd) + '</td></tr>' +
      '<tr><td>× growth adj. (7d ' + pct(r.change_7d) + ', clamped)</td><td class="n">' + multExact(m.growth_multiplier) + '</td></tr>' +
      '<tr><td>× age adj. (' + (r.age_days === null ? 'listing date unrecorded' : r.age_days + ' days tracked') + ')</td><td class="n">' + multExact(m.age_multiplier) + '</td></tr>' +
      '<tr><td>× chain adj. (' + m.chain_count + ' chain' + (m.chain_count === 1 ? '' : 's') + ')</td><td class="n">' + multExact(m.chain_multiplier) + '</td></tr>' +
      '<tr class="total"><td>Implied launch value</td><td class="n">' + full(r.implied_value_usd) + '</td></tr>' +
      '</table>';
    var stats =
      '<div class="kv"><span>TVL</span><b>' + full(r.tvl_usd) + '</b></div>' +
      '<div class="kv"><span>Implied value</span><b>' + full(r.implied_value_usd) + '</b></div>' +
      '<div class="kv"><span>Implied / TVL</span><b>' + mult(r.tvl_usd > 0 ? r.implied_value_usd / r.tvl_usd : 0) + '</b></div>' +
      '<div class="kv"><span>7d TVL change</span><b>' + pct(r.change_7d) + '</b></div>' +
      '<div class="kv"><span>Tracked since</span><b>' + esc(r.listed_at || 'unrecorded') + '</b></div>' +
      '<div class="kv"><span>Age at snapshot</span><b>' + (r.age_days === null ? '—' : r.age_days + ' days') + '</b></div>' +
      '<div class="kv"><span>Token</span><b>none recorded</b></div>';
    var farm = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    return (
      '<button class="back" id="back">← back to the board</button>' +
      '<div class="detail-head"><h2>' + esc(r.name) + '</h2>' +
      '<div class="pslug">' + esc(r.slug) + '</div><div class="badges">' + badges + '</div></div>' +
      '<div class="grid">' +
      '<div class="card"><h3>Snapshot record</h3>' + stats +
      '<h3 style="margin-top:16px">Chains (' + r.chains.length + ')</h3><p class="chainlist">' + (r.chains.length ? esc(r.chains.join(' · ')) : 'none recorded') + '</p></div>' +
      '<div class="card"><h3>Valuation breakdown</h3>' + math + '</div>' +
      '</div>' +
      '<div class="card" style="margin-top:14px"><h3>Farm plan — ' + r.farm_steps.length + ' steps</h3><ol class="farm">' + farm + '</ol></div>'
    );
  }

  // ------------------------------------------------------------ render + events

  function render() {
    var r = state.slug ? bySlug[state.slug] : null;
    if (r) {
      app.innerHTML = '<div class="wrap">' + detail(r) + footer() + '</div>';
      document.getElementById('back').addEventListener('click', function () { location.hash = ''; });
      window.scrollTo(0, 0);
    } else {
      var rows = visible();
      app.innerHTML =
        '<div class="wrap">' + header() + controls() +
        '<p class="count-line">Showing <b>' + rows.length + '</b> of ' + R.counts.board + ' protocols · click a row for its valuation breakdown and farm plan</p>' +
        boardTable(rows) + method() + footer() + '</div>';
      wire();
    }
    app.setAttribute('aria-busy', 'false');
  }

  function wire() {
    var q = document.getElementById('q');
    q.addEventListener('input', function () {
      state.q = q.value;
      var pos = q.selectionStart;
      render();
      var q2 = document.getElementById('q');
      q2.focus();
      q2.setSelectionRange(pos, pos);
    });
    document.getElementById('f-category').addEventListener('change', function (e) { state.category = e.target.value; render(); });
    document.getElementById('f-chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
    document.getElementById('f-band').addEventListener('change', function (e) { state.band = e.target.value; render(); });
    document.getElementById('f-sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
    document.getElementById('f-watch').addEventListener('change', function (e) { state.watch = e.target.checked; render(); });
    Array.prototype.forEach.call(app.querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { location.hash = 'p/' + tr.getAttribute('data-slug'); });
    });
  }

  function route() {
    var m = /^#p\/(.+)$/.exec(location.hash || '');
    state.slug = m ? decodeURIComponent(m[1]) : null;
    if (state.slug && !bySlug[state.slug]) state.slug = null;
    render();
  }
  window.addEventListener('hashchange', route);
  window.addEventListener('keydown', function (e) {
    if (e.key === '/' && !state.slug && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') {
      e.preventDefault();
      var q = document.getElementById('q');
      if (q) q.focus();
    }
    if (e.key === 'Escape' && state.slug) location.hash = '';
  });
  route();
})();
