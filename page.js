// Roda dentro da página da Steam (world MAIN): lê a sessão, o item selecionado no inventário
// e descobre o item_nameid carregando a página da carta em um iframe invisível.
(() => {
  'use strict';
  const safe = (fn) => { try { return fn(); } catch (e) { return null; } };

  function info() {
    return {
      scps: true,
      type: 'info',
      steamId: safe(() => (typeof g_steamID !== 'undefined' && g_steamID) || null),
      sessionId: safe(() => (typeof g_sessionID !== 'undefined' && g_sessionID) || null),
      currency: safe(() => g_rgWalletInfo.wallet_currency) || null,
      country: safe(() => g_rgWalletInfo.wallet_country) || null,
    };
  }

  function selected() {
    return safe(() => {
      const it = g_ActiveInventory && g_ActiveInventory.selectedItem;
      if (!it) return null;
      const d = it.description || it;
      return {
        assetid: it.assetid,
        contextid: it.contextid || d.contextid,
        appid: d.appid || it.appid,
        name: d.market_hash_name,
        display: d.name,
        marketable: !!d.marketable,
      };
    });
  }

  let lastKey = '';
  function sendSelection(force) {
    const s = selected();
    const key = s ? s.appid + '|' + s.assetid : '';
    if (!force && key === lastKey) return;
    lastKey = key;
    window.postMessage({ scps: true, type: 'selected', item: s }, location.origin);
  }

  // ----- descobrir item_nameid via iframe: a própria página pede itemordershistogram?item_nameid=... -----
  const queue = [];
  let active = 0;
  function pump() {
    while (active < 2 && queue.length) {
      const job = queue.shift();
      active++;
      resolveNameId(job).then(() => { active--; pump(); });
    }
  }

  function resolveNameId({ id, appid, name }) {
    return new Promise((done) => {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:-9999px;top:0;width:1100px;height:800px;border:0;visibility:hidden;pointer-events:none';
      f.src = `/market/listings/${appid}/${encodeURIComponent(name)}`;
      const t0 = Date.now();
      let finished = false;
      let iv = null;
      const finish = (nameid, error) => {
        if (finished) return;
        finished = true;
        clearInterval(iv);
        try { f.remove(); } catch (e) {}
        window.postMessage({ scps: true, type: 'nameid', id, nameid: nameid || null, error: error || null }, location.origin);
        done();
      };
      iv = setInterval(() => {
        try {
          const w = f.contentWindow;
          if (w && w.performance) {
            const entries = w.performance.getEntriesByType('resource');
            for (const e of entries) {
              const m = /item(?:ordershistogram|ordersactivity)\?[^#]*item_nameid=(\d+)/.exec(e.name);
              if (m) { finish(m[1]); return; }
            }
            // se a página expõe o id em algum script
            const html = w.document && w.document.documentElement ? w.document.documentElement.innerHTML : '';
            const m2 = /Market_LoadOrderSpread\s*\(\s*["']?(\d+)/.exec(html);
            if (m2) { finish(m2[1]); return; }
          }
        } catch (e) {}
        if (Date.now() - t0 > 10000) {
          let diag = 'sem acesso ao iframe';
          try {
            const names = f.contentWindow.performance.getEntriesByType('resource').map((e) => e.name.replace(location.origin, '')).filter((n) => /market|histogram|nameid/i.test(n));
            diag = `${names.length} requisições de mercado: ${names.slice(0, 3).join(' | ').slice(0, 200)}`;
          } catch (e) {}
          finish(null, 'a página da carta não pediu o histograma (' + diag + ')');
        }
      }, 300);
      (document.body || document.documentElement).appendChild(f);
    });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.scps) return;
    if (e.data.type === 'request') {
      window.postMessage(info(), location.origin);
      sendSelection(true);
    } else if (e.data.type === 'cancel-nameid') {
      queue.length = 0;
    } else if (e.data.type === 'resolve-nameid') {
      queue.push({ id: e.data.id, appid: e.data.appid, name: e.data.name });
      pump();
    }
  });

  setInterval(() => sendSelection(false), 400);
})();