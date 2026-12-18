(() => {
  'use strict';
  if (document.getElementById('scps-panel')) return;

  const APPID = 753;       // Steam Community
  const CONTEXT = 6;       // itens da comunidade (cartas)
  const WORKERS = 3;       // cartas analisadas em paralelo
  const DEFAULTS = { months: 4, minBuyers: 10, undercut: 2, tolerance: 0, gap: 1200, interval: 30, auto: false, useVolume: true };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Sessão (preenchida pelo page.js; com alternativas)
  const html0 = document.documentElement.innerHTML;
  let steamId = (html0.match(/g_steamID\s*=\s*"(\d{17})"/) || [])[1] || null;
  let sessionId = (document.cookie.match(/(?:^|;\s*)sessionid=([^;]+)/) || [])[1] || (html0.match(/g_sessionID\s*=\s*"(\w+)"/) || [])[1] || null;
  let currency = Number((html0.match(/"wallet_currency"\s*:\s*(\d+)/) || [])[1]) || 7; // 7 = BRL
  let country = (html0.match(/"wallet_country"\s*:\s*"(\w\w)"/) || [])[1] || 'BR';

  const approved = new Map();   // assetid -> item aprovado
  const soldAssets = new Set(); // assets já listados nesta sessão
  const matchedNames = new Set();
  const loggedErrors = new Set();
  let running = false;
  let monitoring = false;
  let abort = false;
  let sellAbort = false;
  let iframeFails = 0;
  const stopped = () => sellAbort || (abort && (running || monitoring));
  let currentSel = null;
  let currentData = null;
  let chart = null;

  // ---------- Estilo (visual Steam) ----------
  const style = document.createElement('style');
  style.textContent = `
    #scps-panel{position:fixed;right:14px;bottom:14px;width:430px;max-height:86vh;z-index:99999;display:flex;flex-direction:column;
      background:#1b2838;color:#c6d4df;font:13px "Motiva Sans",Arial,Helvetica,sans-serif;border:1px solid #000;
      box-shadow:0 0 12px #000c;border-radius:3px}
    #scps-head{display:flex;align-items:center;gap:8px;padding:9px 12px;cursor:pointer;user-select:none;
      background:linear-gradient(to right,#2a475e 0%,#1b2838 100%);border-bottom:1px solid #000;color:#fff;font-size:14px;font-weight:bold;letter-spacing:.5px}
    #scps-head .scps-dot{width:8px;height:8px;border-radius:50%;background:#a4d007;box-shadow:0 0 6px #a4d007}
    #scps-head .scps-dot.off{background:#566;box-shadow:none}
    #scps-head .scps-caret{margin-left:auto;color:#67c1f5}
    #scps-body{padding:10px 12px 12px;overflow:auto}
    #scps-panel h4{margin:12px 0 6px;font-size:11px;font-weight:bold;color:#67c1f5;text-transform:uppercase;letter-spacing:1px}
    #scps-panel h4:first-child{margin-top:0}
    .scps-name{color:#fff;font-size:15px;margin-bottom:6px}
    .scps-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;margin-bottom:6px}
    .scps-grid div{background:rgba(0,0,0,.25);padding:5px 8px;border-radius:2px}
    .scps-grid span{display:block;font-size:10px;color:#8ba6b6;text-transform:uppercase;letter-spacing:.5px}
    .scps-grid b{color:#fff;font-weight:normal;font-size:13px}
    .scps-grid b.g{color:#a4d007}
    .scps-badge{display:inline-block;padding:3px 8px;border-radius:2px;font-size:12px;margin:2px 0 6px}
    .scps-ok{background:rgba(91,163,43,.25);color:#a4d007;border:1px solid #5ba32b}
    .scps-no{background:rgba(0,0,0,.3);color:#8f98a0;border:1px solid #3a4b5d}
    #scps-canvas{width:100%;height:150px;display:block;background:rgba(0,0,0,.25);border-radius:2px;margin-bottom:6px}
    #scps-panel .scps-set{display:grid;grid-template-columns:1fr auto;gap:5px 8px;align-items:center;font-size:12px;color:#acb2b8}
    #scps-panel input[type=number]{width:62px;background:rgba(0,0,0,.35);border:1px solid #000;color:#fff;padding:3px 5px;border-radius:2px;
      box-shadow:1px 1px 0 rgba(255,255,255,.06)}
    #scps-panel input[type=number]:focus{outline:none;border-color:#67c1f5}
    #scps-panel .scps-btns{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 4px}
    #scps-panel a.scps-disabled{opacity:.4;pointer-events:none}
    #scps-status{color:#67c1f5;font-size:12px;margin:4px 0}
    #scps-log{max-height:150px;overflow:auto;background:rgba(0,0,0,.3);padding:6px 8px;font-size:12px;line-height:1.55;border-radius:2px}
    #scps-log::-webkit-scrollbar,#scps-body::-webkit-scrollbar{width:8px}
    #scps-log::-webkit-scrollbar-thumb,#scps-body::-webkit-scrollbar-thumb{background:#3a4b5d;border-radius:4px}
    .scps-muted{color:#8f98a0}
  `;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'scps-panel';
  panel.innerHTML = `
    <div id="scps-head"><span class="scps-dot off" id="scps-dot"></span>Steam Card Peak Seller<span class="scps-caret" id="scps-caret">▾</span></div>
    <div id="scps-body">
      <h4>Carta selecionada</h4>
      <div id="scps-info" class="scps-muted">Abra o inventário e clique em uma carta para ver o preço e o gráfico.</div>
      <canvas id="scps-canvas"></canvas>
      <div class="scps-btns">
        <a class="btn_green_white_innerfade btn_small scps-disabled" id="scps-sell-one" href="javascript:void(0)"><span>Vender esta carta</span></a>
      </div>

      <h4>Regras</h4>
      <div class="scps-set">
        <span>Meses de histórico</span><input id="scps-months" type="number" min="1">
        <span>Mín. compradores (ordens no maior lance)</span><input id="scps-buyers" type="number" min="1">
        <span>Abaixar do preço atual (centavos)</span><input id="scps-under" type="number" min="0">
        <span>Tolerância do pico (%)</span><input id="scps-tol" type="number" min="0" step="0.5">
        <span>Intervalo entre consultas (ms)</span><input id="scps-gap" type="number" min="1000" step="100">
        <span>Repetir monitoramento a cada (s)</span><input id="scps-interval" type="number" min="5">
      </div>
      <label class="scps-set" style="margin-top:6px;display:block"><input id="scps-auto" type="checkbox"> Vender automaticamente, sem confirmar</label>
      <label class="scps-set" style="margin-top:4px;display:block"><input id="scps-usevol" type="checkbox"> Sem dados de compradores: usar as vendas das últimas 24h no lugar</label>

      <div class="scps-btns">
        <a class="btn_darkblue_white_innerfade btn_small" id="scps-analyze" href="javascript:void(0)"><span>Analisar inventário</span></a>
        <a class="btn_darkblue_white_innerfade btn_small" id="scps-monitor" href="javascript:void(0)"><span>▶ Monitorar</span></a>
        <a class="btn_green_white_innerfade btn_small scps-disabled" id="scps-sell" href="javascript:void(0)"><span>Vender aprovadas (0)</span></a>
        <a class="btn_grey_white_innerfade btn_small" id="scps-stop" href="javascript:void(0)"><span>Parar</span></a>
      </div>
      <div id="scps-status"></div>
      <h4>Registro</h4>
      <div id="scps-log"></div>
    </div>`;
  document.body.appendChild(panel);
  const $ = (id) => document.getElementById(id);

  $('scps-head').onclick = () => {
    const b = $('scps-body');
    const hide = b.style.display !== 'none';
    b.style.display = hide ? 'none' : '';
    $('scps-caret').textContent = hide ? '▴' : '▾';
  };

  const log = (msg, color) => {
    const d = document.createElement('div');
    d.textContent = msg;
    if (color) d.style.color = color;
    const box = $('scps-log');
    box.appendChild(d);
    while (box.childNodes.length > 400) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  };
  const setStatus = (t) => { $('scps-status').textContent = t; };
  const setDisabled = (el, v) => el.classList.toggle('scps-disabled', !!v);
  function beep() {
    try {
      const c = new (window.AudioContext || window.webkitAudioContext)();
      const o = c.createOscillator(), g = c.createGain();
      o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.08;
      o.start(); o.stop(c.currentTime + 0.25);
    } catch (e) {}
  }

  // ---------- Configurações ----------
  function loadSettings() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('scps-settings2') || '{}'); } catch (e) {}
    s = { ...DEFAULTS, ...s };
    $('scps-months').value = s.months; $('scps-buyers').value = s.minBuyers; $('scps-under').value = s.undercut;
    $('scps-tol').value = s.tolerance; $('scps-gap').value = s.gap < 1000 ? 1200 : s.gap; $('scps-interval').value = s.interval; $('scps-auto').checked = s.auto; $('scps-usevol').checked = s.useVolume;
  }
  function getSettings() {
    const s = {
      months: Number($('scps-months').value) || DEFAULTS.months,
      minBuyers: Number($('scps-buyers').value) || DEFAULTS.minBuyers,
      undercut: Number($('scps-under').value),
      tolerance: Number($('scps-tol').value) || 0,
      gap: Math.max(1000, Number($('scps-gap').value) || DEFAULTS.gap),
      interval: Math.max(5, Number($('scps-interval').value) || DEFAULTS.interval),
      auto: $('scps-auto').checked,
      useVolume: $('scps-usevol').checked,
    };
    if (Number.isNaN(s.undercut)) s.undercut = DEFAULTS.undercut;
    try { localStorage.setItem('scps-settings2', JSON.stringify(s)); } catch (e) {}
    return s;
  }
  loadSettings();

  // ---------- Sessão ----------
  const nidPending = new Map();
  let reqSeq = 0;
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.scps) return;
    const d = e.data;
    if (d.type === 'info') {
      if (d.steamId) steamId = d.steamId;
      if (d.sessionId) sessionId = d.sessionId;
      if (d.currency) currency = Number(d.currency);
      if (d.country) country = d.country;
    } else if (d.type === 'selected') {
      loadCard(d.item);
    } else if (d.type === 'nameid') {
      const p = nidPending.get(d.id);
      if (p) { nidPending.delete(d.id); d.nameid ? p.res(d.nameid) : p.rej(new Error(d.error || 'item_nameid não descoberto')); }
    }
  });
  (async () => {
    for (let i = 0; i < 20 && !steamId; i++) {
      window.postMessage({ scps: true, type: 'request' }, location.origin);
      await sleep(500);
    }
    window.postMessage({ scps: true, type: 'request' }, location.origin);
  })();

  async function ensureSteamId() {
    if (steamId) return steamId;
    try {
      const j = await (await fetch('/chat/clientjstoken', { credentials: 'include' })).json();
      if (j && j.logged_in && j.steamid) steamId = j.steamid;
    } catch (e) {}
    return steamId;
  }
  async function ensureSession() {
    if (sessionId) return sessionId;
    try {
      const t = await (await fetch('/market/', { credentials: 'include' })).text();
      sessionId = (t.match(/g_sessionID\s*=\s*"(\w+)"/) || [])[1] || null;
    } catch (e) {}
    return sessionId;
  }

  // ---------- Requisições com ritmo adaptativo ----------
  let nextSlot = 0, pausedUntil = 0, gap = DEFAULTS.gap, okStreak = 0;
  const baseGap = () => Math.max(1000, Number($('scps-gap').value) || DEFAULTS.gap);
  const checkAbort = () => { if (abort && running) throw new Error('interrompido'); };
  async function sleepA(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { checkAbort(); await sleep(Math.min(200, Math.max(1, end - Date.now()))); }
    checkAbort();
  }
  async function pace() {
    checkAbort();
    const now = Date.now();
    const at = Math.max(now, nextSlot, pausedUntil);
    nextSlot = at + gap;
    if (at > now) await sleepA(at - now);
  }
  function onThrottle() {
    if (Date.now() >= pausedUntil) log('Steam limitou as requisições (429). Pausando 45s e reduzindo o ritmo...', '#e6a23c');
    pausedUntil = Date.now() + 45000;
    nextSlot = pausedUntil;
    gap = Math.min(Math.max(gap, baseGap()) * 1.6, 5000);
    okStreak = 0;
  }
  async function steamFetch(url, as = 'json', headers) {
    gap = Math.max(gap, 0) || baseGap();
    for (let i = 0; i < 4; i++) {
      await pace();
      const r = await fetch(url, headers ? { credentials: 'include', headers } : { credentials: 'include' });
      if (r.status === 429) { onThrottle(); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      okStreak++;
      if (okStreak >= 10 && gap > baseGap()) { gap = Math.max(baseGap(), gap * 0.85); okStreak = 0; }
      return as === 'text' ? r.text() : r.json();
    }
    throw new Error('muitas tentativas (429)');
  }

  // ---------- Steam helpers ----------
  async function getInventory() {
    const items = [];
    let start = '';
    while (true) {
      const url = `/inventory/${steamId}/${APPID}/${CONTEXT}?l=english&count=2000${start ? '&start_assetid=' + start : ''}`;
      const data = await steamFetch(url);
      if (!data || !data.assets) break;
      const desc = new Map((data.descriptions || []).map((d) => [d.classid + '_' + d.instanceid, d]));
      for (const a of data.assets) {
        const d = desc.get(a.classid + '_' + a.instanceid);
        if (!d || !d.marketable) continue;
        const isCard = (d.tags || []).some((t) => t.internal_name === 'item_class_2') || /Trading Card/i.test(d.type || '');
        if (!isCard || soldAssets.has(a.assetid)) continue;
        items.push({ assetid: a.assetid, name: d.market_hash_name, display: d.name });
      }
      if (data.more_items && data.last_assetid) start = data.last_assetid; else break;
    }
    return items;
  }

  function parseMoney(str) {
    const s = String(str || '').replace(/[^\d.,]/g, '');
    if (!s) return 0;
    const m = s.match(/^(.*?)[.,](\d{1,2})$/);
    if (m) return (parseInt(m[1].replace(/\D/g, '') || '0', 10) * 100) + parseInt(m[2].padEnd(2, '0'), 10);
    return parseInt(s.replace(/\D/g, ''), 10) * 100;
  }

  // item_nameid: 1) cache  2) texto da página  3) iframe invisível (lê a requisição que a própria página faz)
  const nidFail = new Map();
  async function getItemNameId(appid, name) {
    const key = 'scps-nid-' + appid + '|' + name;
    try { const c = localStorage.getItem(key); if (c) return c; } catch (e) {}
    const failAt = nidFail.get(key);
    if (failAt && Date.now() - failAt < 600000) throw new Error('item_nameid indisponível (tentando de novo em breve)');

    let id = null;
    try {
      const txt = await steamFetch(`/market/listings/${appid}/${encodeURIComponent(name)}`, 'text',
        { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' });
      const pats = [
        /Market_LoadOrderSpread\s*\(\s*["']?(\d+)/,
        /ItemActivityTicker\s*\.\s*Start\s*\(\s*["']?(\d+)/,
        /item_?name_?id["']?\s*[:=,]\s*["']?(\d+)/i,
        /(?:OrderSpread|nameid)[^0-9<>]{0,40}(\d{6,})/i,
      ];
      for (const p of pats) { const m = txt.match(p); if (m) { id = m[1]; break; } }
    } catch (e) { if (e.message === 'interrompido') throw e; }

    if (!id) {
      if (iframeFails >= 2) { nidFail.set(key, Date.now()); throw new Error('item_nameid indisponível'); }
      id = await new Promise((res, rej) => {
        const rid = ++reqSeq;
        nidPending.set(rid, { res, rej });
        window.postMessage({ scps: true, type: 'resolve-nameid', id: rid, appid, name }, location.origin);
        setTimeout(() => { if (nidPending.has(rid)) { nidPending.delete(rid); rej(new Error('tempo esgotado ao descobrir item_nameid')); } }, 14000);
      }).catch((e) => {
        nidFail.set(key, Date.now());
        if (e.message !== 'interrompido') {
          iframeFails++;
          log(`ℹ item_nameid de ${name}: ${e.message}`, '#e6a23c');
          if (iframeFails >= 2) log('Não consegui descobrir o item_nameid. Seguindo com preço resumido e vendas 24h (sem ordens de compra).', '#e6a23c');
        }
        throw e;
      });
      iframeFails = 0;
    }
    try { localStorage.setItem(key, id); } catch (e) {}
    return id;
  }

  // histórico (cache 30 min) e livro de ordens (cache curto)
  const histCache = new Map();
  const bookCache = new Map();

  const HIST_TTL = 3 * 3600 * 1000;
  async function getHistory(appid, name) {
    const key = appid + '|' + name;
    const c = histCache.get(key);
    if (c && Date.now() - c.at < HIST_TTL) return c.data;
    const lk = 'scps-h|' + key;
    try {
      const raw = JSON.parse(localStorage.getItem(lk) || 'null');
      if (raw && Date.now() - raw.at < HIST_TTL) { histCache.set(key, raw); return raw.data; }
    } catch (e) {}
    const data = await steamFetch(`/market/pricehistory/?appid=${appid}&market_hash_name=${encodeURIComponent(name)}`);
    if (!data || !data.success) throw new Error('sem histórico (confira se está logado)');
    const months = Number($('scps-months').value) || DEFAULTS.months;
    const cut = Date.now() - (months + 1) * 31 * 86400000;
    const prices = (data.prices || []).filter((p) => { const t = Date.parse(String(p[0]).slice(0, 11)); return !(t < cut); });
    const out = { prices, prefix: data.price_prefix || '', suffix: data.price_suffix || '' };
    const entry = { at: Date.now(), data: out };
    histCache.set(key, entry);
    try { localStorage.setItem(lk, JSON.stringify(entry)); } catch (e) {}
    return out;
  }

  // preços de TODAS as cartas de um jogo em uma única requisição (menor preço de venda)
  const bulkCache = new Map();
  async function getBulk(gameId, maxAge) {
    const c = bulkCache.get(gameId);
    if (c && Date.now() - c.at < maxAge) return c.map;
    const map = new Map();
    let start = 0, total = 1;
    while (start < total) {
      const j = await steamFetch(`/market/search/render/?query=&start=${start}&count=100&search_descriptions=0&sort_column=name&sort_dir=asc&appid=${APPID}&category_753_Game%5B%5D=tag_app_${gameId}&category_753_item_class%5B%5D=tag_item_class_2&norender=1`);
      if (!j || !j.success || !j.results || !j.results.length) break;
      total = Number(j.total_count) || 0;
      for (const r of j.results) {
        map.set(r.hash_name, { ask: parseMoney(r.sell_price_text) || Number(r.sell_price) || 0, listings: Number(r.sell_listings) || 0 });
      }
      start += j.results.length;
    }
    bulkCache.set(gameId, { at: Date.now(), map });
    return map;
  }

  // Preço atual (menor venda) via priceoverview: 1 requisição leve
  const askCache = new Map();
  async function getAsk(appid, name, maxAge) {
    const key = appid + '|' + name;
    const c = askCache.get(key);
    if (c && Date.now() - c.at < maxAge) return c.ask;
    const o = await steamFetch(`/market/priceoverview/?appid=${appid}&country=${country}&currency=${currency}&market_hash_name=${encodeURIComponent(name)}`);
    const ask = parseMoney(o && o.lowest_price);
    askCache.set(key, { at: Date.now(), ask });
    return ask;
  }

  // Ordens de compra pelo novo endpoint do Mercado (/market/orderbook), que não usa item_nameid
  let orderbookFails = 0, orderbookBroken = false, obSampleLogged = false;
  function levelsOf(arr) {
    const out = [];
    for (const el of arr) {
      let price, qty;
      if (Array.isArray(el)) { price = el[0]; qty = el[1]; }
      else if (el && typeof el === 'object') {
        const ks = Object.keys(el);
        const pk = ks.find((k) => /price/i.test(k));
        const qk = ['quantity', 'qty', 'count', 'volume', 'amount', 'orders'].map((n) => ks.find((k) => k.toLowerCase().includes(n))).find(Boolean);
        price = pk ? el[pk] : undefined; qty = qk ? el[qk] : undefined;
      }
      const pr = typeof price === 'string' ? parseMoney(price) / 100 : Number(price);
      const q = Number(qty);
      if (Number.isFinite(pr) && pr > 0 && Number.isFinite(q) && q >= 0) out.push({ price: pr, qty: q });
    }
    return out;
  }
  function parseOrderbook(j, askCents) {
    if (j && (j.buy_order_graph || j.highest_buy_order !== undefined)) { // formato antigo
      return { bid: Number(j.highest_buy_order) || 0, bidQty: j.buy_order_graph && j.buy_order_graph[0] ? Number(j.buy_order_graph[0][1]) : 0 };
    }
    const found = { buy: null, sell: null };
    (function walk(o, d) {
      if (!o || typeof o !== 'object' || d > 6) return;
      for (const [k, v] of Object.entries(o)) {
        const side = /buy|bid/i.test(k) ? 'buy' : (/sell|ask/i.test(k) ? 'sell' : null);
        if (side && !found[side]) {
          if (Array.isArray(v) && v.length) found[side] = v;
          else if (v && Array.isArray(v.prices) && Array.isArray(v.volumes)) found[side] = v.prices.map((p, i) => [p, v.volumes[i]]);
        }
        if (v && typeof v === 'object') walk(v, d + 1);
      }
    })(j, 0);
    const buys = found.buy ? levelsOf(found.buy) : [];
    if (!buys.length) return null;
    buys.sort((x, y) => y.price - x.price);
    const top = buys[0];
    let scale = 100;
    const sells = found.sell ? levelsOf(found.sell) : [];
    if (sells.length && askCents > 0) {
      const minSell = Math.min(...sells.map((x) => x.price));
      if (minSell > 0) scale = Math.abs(Math.log(askCents / minSell)) < Math.abs(Math.log(askCents / (minSell * 100))) ? 1 : 100;
    }
    return { bid: Math.round(top.price * scale), bidQty: top.qty };
  }
  async function getOrderbook(appid, name, askCents) {
    const url = `/market/orderbook?q=Load&qp=${encodeURIComponent(JSON.stringify([Number(appid), name]))}`;
    const txt = await steamFetch(url, 'text');
    let j;
    try { j = JSON.parse(txt); } catch (e) { throw new Error('orderbook não é JSON: ' + txt.slice(0, 120)); }
    const r = parseOrderbook(j, askCents);
    if (!r) {
      if (!obSampleLogged) { obSampleLogged = true; log('ℹ orderbook (amostra): ' + txt.slice(0, 500), '#e6a23c'); }
      throw new Error('formato do orderbook não reconhecido');
    }
    return r;
  }

  async function getBook(appid, name, maxAge) {
    const key = appid + '|' + name;
    const c = bookCache.get(key);
    if (c && Date.now() - c.at < maxAge) return c.data;
    const ask = await getAsk(appid, name, maxAge);
    let ob = null;
    if (!orderbookBroken) {
      try { ob = await getOrderbook(appid, name, ask); orderbookFails = 0; }
      catch (e) {
        if (e.message === 'interrompido') throw e;
        orderbookFails++;
        const k = 'ob|' + e.message;
        if (!loggedErrors.has(k)) { loggedErrors.add(k); log(`ℹ ordens de compra de ${name}: ${e.message}`, '#e6a23c'); }
        if (orderbookFails >= 3) { orderbookBroken = true; log('Não consegui ler as ordens de compra. Usando as vendas das últimas 24h no lugar.', '#e6a23c'); }
      }
    }
    const data = { ask, bid: ob ? ob.bid : 0, bidQty: ob ? ob.bidQty : null };
    bookCache.set(key, { at: Date.now(), data });
    return data;
  }

  async function fetchCardData(appid, name, maxAge = 15000) {
    const hist = await getHistory(appid, name);
    const book = await getBook(appid, name, maxAge);
    return { ...hist, ...book };
  }

  // ["Dec 18 2026 01: +0", 0.123, "15"] -> {t, v, vol}
  function toPoints(prices, months) {
    const limit = new Date();
    limit.setMonth(limit.getMonth() - months);
    const out = [];
    for (const p of prices) {
      const s = String(p[0]);
      const t = Date.parse(s.slice(0, 11)) + (parseInt(s.slice(12, 14), 10) || 0) * 3600000;
      if (!Number.isNaN(t) && t >= limit.getTime()) out.push({ t, v: Number(p[1]), vol: Number(p[2]) || 0 });
    }
    return out;
  }
  const peakOf = (pts) => pts.reduce((m, p) => (p.v > m ? p.v : m), 0);

  function evaluate(data, s) {
    const pts = toPoints(data.prices, s.months);
    const peak = Math.round(peakOf(pts) * 100);
    const atPeak = data.ask > 0 && data.ask >= peak * (1 - s.tolerance / 100);
    const lastT = pts.length ? pts[pts.length - 1].t : 0;
    const vol24 = pts.filter((p) => p.t >= lastT - 86400000).reduce((a, p) => a + p.vol, 0);
    let buyers = data.bidQty, src = 'ordens de compra';
    if (buyers === null && s.useVolume) { buyers = vol24; src = 'vendas 24h'; }
    const enough = buyers !== null && buyers >= s.minBuyers;
    const target = data.ask - s.undercut;
    return { pts, peak, atPeak, enough, target, vol24, buyers, src, match: atPeak && enough && target > 0 };
  }

  // preço que o comprador paga -> valor que o vendedor recebe (5% Steam + 10% do jogo, mínimo 1 centavo cada)
  function sellerReceives(buyerCents) {
    for (let r = buyerCents; r >= 1; r--) {
      const fee = Math.max(1, Math.floor(r * 0.05)) + Math.max(1, Math.floor(r * 0.10));
      if (r + fee <= buyerCents) return r;
    }
    return 1;
  }

  async function sellItem(appid, contextid, assetid, buyerCents) {
    await pace();
    const body = new URLSearchParams({
      sessionid: sessionId, appid, contextid, assetid, amount: 1, price: sellerReceives(buyerCents),
    });
    const r = await fetch('/market/sellitem/', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body,
    });
    if (r.status === 429) { onThrottle(); throw new Error('limite da Steam (429), tente novamente'); }
    return r.json();
  }

  // ---------- Exibição: preço + gráfico ----------
  const money = (data, cents) => {
    const n = (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${data.prefix ? data.prefix + ' ' : ''}${n}${data.suffix ? ' ' + data.suffix : ''}`;
  };

  function showCard(title, data, extra) {
    const s = getSettings();
    const ev = evaluate(data, s);
    const pts = ev.pts;
    const vol24 = ev.vol24;
    const diff = ev.peak ? ((data.ask / ev.peak - 1) * 100).toFixed(1) : '0';

    chart = { pts, peak: ev.peak / 100, data, hover: -1 };
    currentData = { ...data, title, extra };

    $('scps-info').className = '';
    $('scps-info').innerHTML = `
      <div class="scps-name">${esc(title)}</div>
      <div class="scps-grid">
        <div><span>Menor venda</span><b class="g">${data.ask ? money(data, data.ask) : '—'}</b></div>
        <div><span>Maior compra</span><b>${data.bidQty === null ? 'indisponível' : `${data.bid ? money(data, data.bid) : '—'} (${data.bidQty} ordens)`}</b></div>
        <div><span>Pico de ${s.months} meses</span><b>${ev.peak ? money(data, ev.peak) : '—'}</b></div>
        <div><span>Vendidas ~24h</span><b>${vol24}</b></div>
      </div>
      <span class="scps-badge ${ev.match ? 'scps-ok' : 'scps-no'}">${
        ev.match ? '✔ No pico e com compradores suficientes'
          : (ev.atPeak ? (ev.buyers === null ? 'No pico, mas sem dados de compradores' : `No pico, mas poucos compradores (${ev.buyers} ${ev.src})`) : `Abaixo do pico (${diff}%)`)}</span>`;
    drawChart();
    updateSellOne();
  }

  function drawChart() {
    const c = $('scps-canvas');
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth || 400, H = 150;
    c.width = W * dpr; c.height = H * dpr;
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    g.font = '10px Arial';
    if (!chart || !chart.pts.length) {
      g.fillStyle = '#8f98a0'; g.fillText('Sem dados para exibir', 12, 20);
      return;
    }
    const pts = chart.pts, padL = 46, padR = 8, padT = 12, padB = 18;
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    let vmin = Math.min(...pts.map((p) => p.v)), vmax = Math.max(...pts.map((p) => p.v));
    const span = (vmax - vmin) || vmax * 0.1 || 0.01;
    vmin = Math.max(0, vmin - span * 0.1); vmax += span * 0.1;
    const X = (t) => padL + ((t - t0) / ((t1 - t0) || 1)) * (W - padL - padR);
    const Y = (v) => padT + (1 - (v - vmin) / ((vmax - vmin) || 1)) * (H - padT - padB);
    const fmtV = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    g.strokeStyle = 'rgba(255,255,255,.08)'; g.fillStyle = '#8ba6b6'; g.lineWidth = 1; g.textAlign = 'right';
    for (let i = 0; i <= 3; i++) {
      const v = vmin + ((vmax - vmin) * i) / 3, y = Y(v);
      g.beginPath(); g.moveTo(padL, y); g.lineTo(W - padR, y); g.stroke();
      g.fillText(fmtV(v), padL - 4, y + 3);
    }
    g.textAlign = 'center';
    const d = new Date(t0); d.setDate(1); d.setHours(0, 0, 0, 0); d.setMonth(d.getMonth() + 1);
    while (d.getTime() <= t1) {
      const x = X(d.getTime());
      g.strokeStyle = 'rgba(255,255,255,.05)'; g.beginPath(); g.moveTo(x, padT); g.lineTo(x, H - padB); g.stroke();
      g.fillText(d.toLocaleDateString(undefined, { month: 'short' }), x, H - 5);
      d.setMonth(d.getMonth() + 1);
    }
    const grad = g.createLinearGradient(0, padT, 0, H - padB);
    grad.addColorStop(0, 'rgba(103,193,245,.35)'); grad.addColorStop(1, 'rgba(103,193,245,0)');
    g.beginPath(); g.moveTo(X(pts[0].t), H - padB);
    pts.forEach((p) => g.lineTo(X(p.t), Y(p.v)));
    g.lineTo(X(pts[pts.length - 1].t), H - padB); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v))));
    g.strokeStyle = '#67c1f5'; g.lineWidth = 1.5; g.stroke();
    g.setLineDash([4, 3]); g.strokeStyle = '#a4d007'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(padL, Y(chart.peak)); g.lineTo(W - padR, Y(chart.peak)); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#a4d007'; g.textAlign = 'left'; g.fillText('pico', padL + 3, Y(chart.peak) - 3);
    if (chart.data.ask) {
      const ya = Y(chart.data.ask / 100);
      if (ya >= padT && ya <= H - padB) {
        g.setLineDash([2, 3]); g.strokeStyle = '#e6a23c';
        g.beginPath(); g.moveTo(padL, ya); g.lineTo(W - padR, ya); g.stroke(); g.setLineDash([]);
      }
    }
    if (chart.hover >= 0) {
      const p = pts[chart.hover], x = X(p.t), y = Y(p.v);
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.moveTo(x, padT); g.lineTo(x, H - padB); g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      const txt = `${new Date(p.t).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${money(chart.data, Math.round(p.v * 100))} · ${p.vol} vendidas`;
      const w = g.measureText(txt).width + 12, bx = Math.min(Math.max(x - w / 2, 2), W - w - 2);
      g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(bx, 2, w, 16);
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.fillText(txt, bx + 6, 13);
    }
  }

  $('scps-canvas').addEventListener('mousemove', (e) => {
    if (!chart || !chart.pts.length) return;
    const c = $('scps-canvas'), rect = c.getBoundingClientRect();
    const padL = 46, padR = 8, W = rect.width;
    const t0 = chart.pts[0].t, t1 = chart.pts[chart.pts.length - 1].t;
    const t = t0 + ((e.clientX - rect.left - padL) / (W - padL - padR)) * (t1 - t0);
    let best = 0, bd = Infinity;
    chart.pts.forEach((p, i) => { const dd = Math.abs(p.t - t); if (dd < bd) { bd = dd; best = i; } });
    chart.hover = best; drawChart();
  });
  $('scps-canvas').addEventListener('mouseleave', () => { if (chart) { chart.hover = -1; drawChart(); } });
  window.addEventListener('resize', drawChart);

  // ---------- Carta selecionada no inventário ----------
  let loadToken = 0;
  async function loadCard(sel) {
    currentSel = sel; currentData = null; chart = null; drawChart(); updateSellOne();
    if (!sel || !sel.name) {
      $('scps-info').className = 'scps-muted';
      $('scps-info').textContent = 'Selecione uma carta no inventário para ver o preço e o gráfico.';
      return;
    }
    if (!sel.marketable) {
      $('scps-info').className = 'scps-muted';
      $('scps-info').textContent = `${sel.display}: este item não pode ser vendido no Mercado.`;
      return;
    }
    const token = ++loadToken;
    $('scps-info').className = 'scps-muted';
    $('scps-info').textContent = `Carregando ${sel.display}...`;
    await sleep(400);
    if (token !== loadToken) return;
    try {
      const data = await fetchCardData(sel.appid, sel.name);
      if (token !== loadToken) return;
      showCard(sel.display || sel.name, data, sel);
    } catch (e) {
      if (token !== loadToken) return;
      $('scps-info').className = 'scps-muted';
      $('scps-info').textContent = `Não foi possível carregar ${sel.display}: ${e.message}`;
    }
  }

  function updateSellOne() {
    const ok = currentSel && currentSel.marketable && currentData && currentData.ask > 0 && currentData.extra === currentSel;
    setDisabled($('scps-sell-one'), !ok);
    const span = $('scps-sell-one').querySelector('span');
    span.textContent = ok ? `Vender esta por ${money(currentData, currentData.ask - getSettings().undercut)}` : 'Vender esta carta';
  }

  async function sellSelected() {
    if (!currentSel || !currentData) return;
    const s = getSettings();
    const price = currentData.ask - s.undercut;
    if (price <= 0) return;
    if (!confirm(`Listar "${currentSel.display}" por ${money(currentData, price)}?`)) return;
    if (!(await ensureSession())) { log('Não consegui ler sua sessão da Steam. Recarregue a página (F5).', '#e74c3c'); return; }
    try {
      const res = await sellItem(currentSel.appid, currentSel.contextid || CONTEXT, currentSel.assetid, price);
      if (res.success) { soldAssets.add(currentSel.assetid); log(`💰 Listada: ${currentSel.display} por ${money(currentData, price)}${res.requires_confirmation ? ' (confirme no app Steam)' : ''}`, '#a4d007'); }
      else log(`❌ ${currentSel.display}: ${res.message || 'falhou'}`, '#e74c3c');
    } catch (e) { log(`❌ ${currentSel.display}: ${e.message}`, '#e74c3c'); }
  }

  // ---------- Análise (uma vez ou em monitoramento contínuo) ----------
  const clock = () => new Date().toLocaleTimeString();

  async function runCycle(s, verbose, cycleNo) {
    if (!(await ensureSteamId())) throw new Error('Não consegui identificar sua conta. Atualize a página (F5).');
    const inv = await getInventory();
    const groups = new Map();
    for (const it of inv) { if (!groups.has(it.name)) groups.set(it.name, []); groups.get(it.name).push(it); }
    const names = [...groups.keys()];
    if (verbose) log(`${inv.length} cartas vendáveis, ${names.length} tipos diferentes.`);

    const matches = [];
    let idx = 0, done = 0;
    async function worker() {
      while (!abort) {
        const i = idx++;
        if (i >= names.length) return;
        const name = names[i], list = groups.get(name);
        try {
          setStatus(`${monitoring ? `Ciclo ${cycleNo} · ` : ''}Analisando ${i + 1}/${names.length}: ${name}`);
          if (verbose) log(`[${i + 1}/${names.length}] Analisando ${name} x${list.length}...`, '#67c1f5');
          const hist = await getHistory(APPID, name);
          const ask0 = await getAsk(APPID, name, monitoring ? 10000 : 20000);
          let data = { ...hist, ask: ask0, bid: 0, bidQty: null };
          if (evaluate(data, s).atPeak && data.ask - s.undercut > 0) {
            try {
              const book = await getBook(APPID, name, monitoring ? 10000 : 20000);
              data = { ...data, ...book, ask: book.ask || data.ask };
            } catch (e) { if (e.message === 'interrompido') throw e; }
          }
          const ev = evaluate(data, s);
          done++;
          for (const it of list) approved.delete(it.assetid);
          const line = `[${i + 1}/${names.length}] ${name} x${list.length} | atual ${(data.ask / 100).toFixed(2)} | pico ${(ev.peak / 100).toFixed(2)} | compradores ${ev.buyers === null ? '?' : ev.buyers} (${ev.src})`;
          if (ev.match) {
            for (const it of list) approved.set(it.assetid, { ...it, price: ev.target });
            matches.push(`${name} x${list.length} por ${(ev.target / 100).toFixed(2)}`);
            if (!matchedNames.has(name)) {
              matchedNames.add(name);
              log(`✅ BATE NOS PARÂMETROS: ${line} → vender a ${(ev.target / 100).toFixed(2)}`, '#a4d007');
              beep();
              if (!monitoring) showCard(list[0].display || name, data, null);
            } else if (verbose) {
              log(`✅ BATE NOS PARÂMETROS: ${line} → vender a ${(ev.target / 100).toFixed(2)}`, '#a4d007');
            }
          } else {
            matchedNames.delete(name);
            if (verbose) {
              const why = !ev.atPeak ? 'abaixo do pico' : (ev.buyers === null ? 'sem dados de compradores' : 'poucos compradores');
              log(`⏭ ${line} (${why})`, '#8f98a0');
            }
          }
          updateSellBtn();
        } catch (e) {
          if (e.message === 'interrompido') return;
          done++;
          const k = name + '|' + e.message;
          if (verbose || !loggedErrors.has(k)) { loggedErrors.add(k); log(`⚠ ${name}: ${e.message}`, '#e6a23c'); }
        }
      }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    return { total: names.length, matches };
  }

  async function analyze() {
    if (running || monitoring) return;
    abort = false; running = true; updateButtons();
    const s = getSettings();
    try {
      const r = await runCycle(s, true, 0);
      log(`Análise concluída. ${approved.size} carta(s) aprovada(s).`, '#67c1f5');
      if (r.matches.length) { log('Cartas que batem com os parâmetros:', '#a4d007'); r.matches.forEach((m) => log('  • ' + m, '#a4d007')); }
      else log('Nenhuma carta bate com os parâmetros agora.', '#8f98a0');
      setStatus(`Concluído às ${clock()}.`);
      if (s.auto && approved.size && !abort) await sellApproved(true);
    } catch (e) { if (e.message !== 'interrompido') log('Erro: ' + e.message, '#e74c3c'); }
    running = false; abort = false; updateButtons();
  }

  async function startMonitor() {
    if (running || monitoring) return;
    const s0 = getSettings();
    if (s0.auto && !confirm('A venda automática está ligada: toda carta que bater nos parâmetros será listada sem pedir confirmação. Continuar?')) return;
    abort = false; monitoring = true; updateButtons();
    log('▶ Monitoramento iniciado.', '#67c1f5');
    let n = 0;
    while (!abort) {
      n++;
      running = true; updateButtons();
      const s = getSettings();
      try {
        const r = await runCycle(s, false, n);
        setStatus(`Ciclo ${n} às ${clock()}: ${r.total} tipos, ${r.matches.length} batem.`);
        if (s.auto && approved.size && !abort) await sellApproved(true);
      } catch (e) { if (e.message !== 'interrompido') log('Erro: ' + e.message, '#e74c3c'); }
      running = false; updateButtons();
      for (let t = getSettings().interval; t > 0 && !abort; t--) {
        const base = $('scps-status').textContent.split(' · próximo')[0];
        setStatus(`${base} · próximo em ${t}s`);
        await sleep(1000);
      }
    }
    monitoring = false; running = false; abort = false; updateButtons();
    setStatus('Monitoramento parado.');
    log('■ Monitoramento parado.', '#67c1f5');
  }

  async function sellApproved(skipConfirm) {
    if (!approved.size) return;
    if (!skipConfirm && !confirm(`Listar ${approved.size} carta(s) no Mercado?`)) return;
    if (!(await ensureSession())) { log('Não consegui ler sua sessão da Steam. Recarregue a página (F5).', '#e74c3c'); return; }
    sellAbort = false;
    const queue = Array.from(approved.values());
    for (const it of queue) {
      if (stopped()) break;
      try {
        const res = await sellItem(APPID, CONTEXT, it.assetid, it.price);
        if (res.success) {
          soldAssets.add(it.assetid); approved.delete(it.assetid);
          log(`💰 Listada: ${it.display} por ${(it.price / 100).toFixed(2)}${res.requires_confirmation ? ' (confirme no app Steam)' : ''}`, '#a4d007');
        } else log(`❌ ${it.display}: ${res.message || 'falhou'}`, '#e74c3c');
      } catch (e) { if (e.message !== 'interrompido') log(`❌ ${it.display}: ${e.message}`, '#e74c3c'); }
      updateSellBtn();
      await sleep(1200);
    }
  }

  function updateSellBtn() {
    const b = $('scps-sell');
    setDisabled(b, approved.size === 0);
    b.querySelector('span').textContent = `Vender aprovadas (${approved.size})`;
  }
  function updateButtons() {
    setDisabled($('scps-analyze'), running || monitoring);
    $('scps-monitor').querySelector('span').textContent = monitoring ? '■ Parar monitor' : '▶ Monitorar';
    setDisabled($('scps-monitor'), running && !monitoring);
    $('scps-dot').classList.toggle('off', !monitoring);
    updateSellBtn();
  }

  function requestStop() {
    abort = true; sellAbort = true;
    for (const [id, p] of nidPending) { nidPending.delete(id); p.rej(new Error('interrompido')); }
    window.postMessage({ scps: true, type: 'cancel-nameid' }, location.origin);
    if (running || monitoring) setStatus('Parando...');
  }
  $('scps-analyze').onclick = analyze;
  $('scps-monitor').onclick = () => { if (monitoring) requestStop(); else startMonitor(); };
  $('scps-sell').onclick = () => sellApproved(false);
  $('scps-sell-one').onclick = sellSelected;
  $('scps-stop').onclick = requestStop;
  ['scps-months', 'scps-under', 'scps-buyers', 'scps-tol', 'scps-gap', 'scps-interval'].forEach((id) =>
    $(id).addEventListener('change', () => { getSettings(); if (currentData) showCard(currentData.title, currentData, currentData.extra); })
  );
  updateButtons();
  drawChart();
})();