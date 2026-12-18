/* VMC Training App · camada Supabase
   Faz o app (o mesmo index.html do Claude) funcionar fora do claude.ai:
   - login por e-mail e senha (Supabase Auth);
   - window.claude.use('db' | 'user' | 'downloads') com a mesma interface que o app já usa;
   - caminhos do app ("logs/x", "portal/{uid}/logs/x", "claims/{uid}") viram linhas da tabela docs. */
(function () {
  var SB_URL = 'https://fiuofnsvzkeclurjaysm.supabase.co';
  var SB_KEY = 'sb_publishable_qA_1wI8bPkRQtKRKB2XJ-Q_4wVr0wcV';
  var sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'vmc-auth' } });
  window.VMC_SUPA = true;
  window.VMC_SB = sb;
  window.VMC_APP_URL = location.origin + location.pathname.replace(/index\.html$/, '');

  var ME = null, TRAINER = false, LINK = null, CLAIM = null;
  var COLL_OK = ['students', 'logs', 'programs', 'pairs', 'notes', 'forms', 'checkins', 'photos', 'bank', 'meta', 'portal'];

  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function merge(a, b) { for (var k in b) { if (isObj(b[k])) { if (!isObj(a[k])) a[k] = {}; merge(a[k], b[k]); } else a[k] = b[k]; } return a; }
  function tid() { return TRAINER ? ME.id : (LINK && LINK.trainer_id); }

  /* caminho do app -> { coll, id } */
  function mapDoc(p) {
    var s = String(p).split('/');
    if (s[0] === 'portal' && s.length === 4) return { coll: s[2], id: s[3] };
    if (s[0] === 'portal' && s.length === 2) return { coll: 'portal', id: s[1] };
    if (s[0] === 'claims') return { claims: true, id: s[1] };
    if (s.length === 2) return { coll: s[0], id: s[1] };
    return null;
  }
  function mapColl(c) {
    var s = String(c).split('/');
    if (s[0] === 'portal' && s.length === 3) return s[2];
    if (s[0] === 'claims') return null;
    return s.length === 1 ? s[0] : null;
  }
  function snapOf(row) { return { exists: !!row, data: function () { return row ? clone(row.data) : null; } }; }
  function err(e) { var x = new Error((e && e.message) || 'erro'); x.code = (e && e.code) || 'error'; return x; }

  function readRow(m) {
    var q = sb.from('docs').select('data,updated_at').eq('coll', m.coll).eq('id', m.id);
    if (TRAINER) q = q.eq('trainer_id', ME.id);
    return q.maybeSingle().then(function (r) { if (r.error) throw err(r.error); return r.data; });
  }
  function writeRow(m, data) {
    if (COLL_OK.indexOf(m.coll) < 0) return Promise.resolve();
    return sb.from('docs').upsert({ trainer_id: tid(), coll: m.coll, id: m.id, data: data }, { onConflict: 'trainer_id,coll,id' })
      .then(function (r) { if (r.error) throw err(r.error); });
  }

  function claimsDoc(id) {
    return {
      get: function () {
        if (LINK) return Promise.resolve(snapOf({ data: { status: 'ok', sid: LINK.student_id } }));
        return Promise.resolve(snapOf(CLAIM ? { data: CLAIM } : null));
      },
      set: function (d) {
        return sb.rpc('claim_invite', { p_code: String(d.code || '') }).then(function (r) {
          if (r.error) { CLAIM = { code: d.code, status: 'invalid' }; return; }
          var row = (r.data || [])[0]; if (row) LINK = row; CLAIM = { code: d.code, status: 'ok' };
        });
      },
      update: function () { return Promise.resolve(); },
      delete: function () { CLAIM = null; return Promise.resolve(); }
    };
  }

  var DB = {
    doc: function (p) {
      var m = mapDoc(p);
      if (m && m.claims) return claimsDoc(m.id);
      if (!m) return { get: function () { return Promise.resolve(snapOf(null)); }, set: function () { return Promise.resolve(); }, update: function () { return Promise.resolve(); }, delete: function () { return Promise.resolve(); } };
      return {
        get: function () { return readRow(m).then(snapOf); },
        set: function (d) { return writeRow(m, clone(d)); },
        update: function (d) {
          return readRow(m).then(function (row) {
            if (!row) { var e = new Error('not found'); e.code = 'not_found'; throw e; }
            return writeRow(m, merge(clone(row.data) || {}, clone(d)));
          });
        },
        delete: function () {
          var q = sb.from('docs').delete().eq('coll', m.coll).eq('id', m.id).eq('trainer_id', tid());
          return q.then(function (r) { if (r.error) throw err(r.error); });
        }
      };
    },
    collection: function (c) {
      var coll = mapColl(c);
      return {
        onSnapshot: function (cb, onErr) {
          if (!coll || COLL_OK.indexOf(coll) < 0) { setTimeout(function () { cb({ docs: [], metadata: { fromCache: false } }); }, 30); return function () { }; }
          var rows = {}, alive = true, chan = null, tmr = null;
          function emit() { cb({ docs: Object.keys(rows).map(function (id) { var d = rows[id]; return { id: id, data: function () { return clone(d); } }; }), metadata: { fromCache: false } }); }
          function loadAll() {
            var out = {}, page = 0, size = 1000;
            function step() {
              var q = sb.from('docs').select('id,data').eq('coll', coll).range(page * size, page * size + size - 1);
              if (TRAINER) q = q.eq('trainer_id', ME.id);
              return q.then(function (r) {
                if (r.error) throw err(r.error);
                r.data.forEach(function (x) { out[x.id] = x.data; });
                if (r.data.length === size) { page++; return step(); }
                return out;
              });
            }
            return step();
          }
          function refresh() { return loadAll().then(function (o) { if (!alive) return; rows = o; emit(); }); }
          refresh().then(function () {
            chan = sb.channel('docs-' + coll + '-' + Math.random().toString(36).slice(2))
              .on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'coll=eq.' + coll }, function (ev) {
                var n = ev.new, o = ev.old;
                if (ev.eventType === 'DELETE') { if (o && o.id != null) { delete rows[o.id]; emit(); } }
                else if (n && n.id != null && (!TRAINER || n.trainer_id === ME.id)) { rows[n.id] = n.data; emit(); }
              }).subscribe();
            tmr = setInterval(function () { refresh().catch(function () { }); }, 60000);
          }, function (e) { if (onErr) onErr(e); });
          return function () { alive = false; clearInterval(tmr); if (chan) sb.removeChannel(chan); };
        }
      };
    }
  };

  var USER = {
    isOwner: function () { return TRAINER; },
    canEdit: function () { return TRAINER; },
    id: function () { return Promise.resolve(ME ? ME.id : null); },
    signOut: function () { return sb.auth.signOut().then(function () { location.reload(); }); }
  };

  var DOWNLOADS = {
    save: function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([typeof o.data === 'string' ? o.data : JSON.stringify(o.data)], { type: 'application/octet-stream' });
      var f = null; try { f = new File([blob], o.filename, { type: blob.type }); } catch (e) { }
      if (f && navigator.canShare && navigator.canShare({ files: [f] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) return navigator.share({ files: [f] }).catch(function (e) { if (e && e.name === 'AbortError') { var x = new Error('declined'); x.code = 'declined'; throw x; } });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = o.filename; document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      return Promise.resolve();
    }
  };

  /* IA: função "ai" no Supabase (Claude via API). Só existe para o treinador e se a chave estiver configurada. */
  var SAMPLE_P = null;
  function sampleProvider() {
    if (!TRAINER) return Promise.resolve(null);
    if (!SAMPLE_P) SAMPLE_P = sb.functions.invoke('ai', { body: { ping: true } }).then(function (r) {
      if (r.error || !r.data || !r.data.ok) return null;
      return function (prompt, opts) {
        return sb.functions.invoke('ai', { body: { prompt: prompt, tier: opts && opts.modelTier } }).then(function (x) {
          if (x.error || !x.data || x.data.error) { var e = new Error((x.data && x.data.detail) || 'ai'); e.code = (x.data && x.data.error === 'not_granted') ? 'not_granted' : 'error'; throw e; }
          return { text: x.data.text };
        });
      };
    }, function () { return null; });
    return SAMPLE_P;
  }
  /* Agenda: função "cal" no Supabase lê o endereço secreto iCal do Google Agenda. Mesma interface do conector do Claude. */
  function calKey(args) { return 'vmc-cal:' + String(args.startTime).slice(0, 13) + '|' + String(args.endTime).slice(0, 13); }
  function calCached(args) { try { var c = JSON.parse(localStorage.getItem(calKey(args)) || 'null'); return c && Date.now() - c.at < 7 * 864e5 ? c : null; } catch (e) { return null; } }
  function calFetch(args) {
    var from = new Date(args.startTime), to = new Date(args.endTime);
    return sb.functions.invoke('cal', { body: { from: from.toISOString(), to: to.toISOString() } }).then(function (r) {
      if (r.error || !r.data || r.data.error) { var e = new Error('agenda'); e.code = (r.data && r.data.error) || 'upstream_error'; throw e; }
      try {
        localStorage.setItem(calKey(args), JSON.stringify({ at: Date.now(), events: r.data.events }));
        Object.keys(localStorage).filter(function (k) { return k.indexOf('vmc-cal:') === 0; }).sort().slice(0, -40).forEach(function (k) { localStorage.removeItem(k); });
      } catch (e) {}
      return { payload: { events: r.data.events } };
    });
  }
  /* mostra na hora o que já foi carregado antes e atualiza por trás */
  function calCall(args) {
    var c = calCached(args), f = calFetch(args);
    if (c) { f.catch(function () {}); return Promise.resolve({ payload: { events: c.events } }); }
    return f;
  }
  var MCP_P = null;
  function mcpProvider() {
    if (!TRAINER) return Promise.resolve(null);
    if (!MCP_P) MCP_P = (localStorage.getItem('vmc-cal-ok') ? Promise.resolve({ data: { ok: true } }) : sb.functions.invoke('cal', { body: { ping: true } })).then(function (r) {
      if (r.error || !r.data || !r.data.ok) return null;
      try { localStorage.setItem('vmc-cal-ok', '1'); } catch (e) {}
      return {
        callTool: function (srv, tool, args) { return calCall(args); },
        watchTool: function (srv, tool, args, cb, opts) {
          var alive = true;
          var c0 = calCached(args); if (c0) setTimeout(function () { if (alive) cb({ type: 'data', result: { payload: { events: c0.events }, cache: { storedAt: c0.at } } }); }, 0);
          function run() { calFetch(args).then(function (res) { if (alive) cb({ type: 'data', result: { payload: res.payload, cache: { storedAt: Date.now() } } }); }, function (e) { if (alive) cb({ type: 'error', error: { code: e.code } }); }); }
          run(); var t = setInterval(run, (opts && opts.refetchInterval) || 300000);
          return function () { alive = false; clearInterval(t); };
        }
      };
    }, function () { return null; });
    return MCP_P;
  }
  var ready = new Promise(function (res) { window.__vmcReady = res; });
  window.claude = {
    use: function (n) {
      return ready.then(function () { return n === 'mcp' ? mcpProvider() : n === 'sample' ? sampleProvider() : n === 'db' ? DB : n === 'user' ? USER : n === 'downloads' ? DOWNLOADS : null; });
    }
  };

  /* ---------- tela de login ---------- */
  var CSS = '#vmcauth{position:fixed;inset:0;z-index:9999;background:var(--paper,#f2f2f0);display:flex;align-items:center;justify-content:center;padding:24px;font-family:Poppins,system-ui,sans-serif}'
    + '#vmcauth .bx{width:100%;max-width:380px;background:#fff;border-radius:20px;padding:26px 22px;box-shadow:0 2px 20px rgba(0,0,0,.06)}'
    + '#vmcauth h1{font-size:22px;margin:14px 0 4px}#vmcauth p{color:#666;font-size:13.5px;margin:0 0 16px;line-height:1.45}'
    + '#vmcauth label{display:block;font-size:12px;font-weight:600;color:#555;margin:12px 0 5px}'
    + '#vmcauth input{width:100%;box-sizing:border-box;height:46px;border:1px solid #ddd;border-radius:12px;padding:0 14px;font:inherit;font-size:16px}'
    + '#vmcauth button.go{width:100%;height:50px;margin-top:18px;border:0;border-radius:14px;background:#22262a;color:#fff;font:inherit;font-weight:600;font-size:16px}'
    + '#vmcauth .sw{display:flex;background:#eee;border-radius:12px;padding:3px;margin-bottom:6px}#vmcauth .sw button{flex:1;height:36px;border:0;border-radius:10px;background:none;font:inherit;font-weight:600;color:#666}'
    + '#vmcauth .sw button[aria-pressed=true]{background:#fff;color:#111;box-shadow:0 1px 3px rgba(0,0,0,.08)}#vmcauth .msg{min-height:18px;font-size:13px;margin-top:12px;color:#b4532a}#vmcauth .ok{color:#2f7d4f}'
    + '#vmcauth .lk{display:block;margin:14px auto 0;background:none;border:0;color:#666;font:inherit;font-size:13px;text-decoration:underline}';
  function authUI(mode) {
    var en = /^en/i.test(navigator.language || '') && !/^pt/i.test(localStorage.getItem('vmc-lang') || '');
    var T = en ? { t: 'Welcome', s: 'Sign in to see your training. First time? Create your account, then enter the code Victor sent you.', in: 'Sign in', up: 'Create account', em: 'Email', pw: 'Password', pw2: 'at least 6 characters', fg: 'Forgot my password', sent: 'We sent you an email to reset your password.', bad: 'Wrong email or password.', made: 'Account created. Signing in…', need: 'Fill in email and password.' }
      : { t: 'Bem-vindo(a)', s: 'Entre para ver seu treino. Primeira vez? Crie sua conta e depois use o código que o Victor te mandou.', in: 'Entrar', up: 'Criar conta', em: 'E-mail', pw: 'Senha', pw2: 'mínimo 6 caracteres', fg: 'Esqueci minha senha', sent: 'Enviamos um e-mail para você criar uma senha nova.', bad: 'E-mail ou senha incorretos.', made: 'Conta criada. Entrando…', need: 'Preencha e-mail e senha.' };
    var el = document.getElementById('vmcauth');
    if (!el) { var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); el = document.createElement('div'); el.id = 'vmcauth'; document.body.appendChild(el); }
    el.innerHTML = '<form class="bx" novalidate><img src="icon-192.png" alt="VMC" width="56" height="56" style="border-radius:14px"><h1>' + T.t + '</h1><p>' + T.s + '</p>'
      + '<div class="sw"><button type="button" data-m="in" aria-pressed="' + (mode !== 'up') + '">' + T.in + '</button><button type="button" data-m="up" aria-pressed="' + (mode === 'up') + '">' + T.up + '</button></div>'
      + '<label for="vmce">' + T.em + '</label><input id="vmce" type="email" autocomplete="email" inputmode="email" autocapitalize="off">'
      + '<label for="vmcp">' + T.pw + '</label><input id="vmcp" type="password" autocomplete="' + (mode === 'up' ? 'new-password' : 'current-password') + '" placeholder="' + (mode === 'up' ? T.pw2 : '') + '">'
      + '<button class="go" type="submit">' + (mode === 'up' ? T.up : T.in) + '</button><div class="msg"></div>'
      + (mode !== 'up' ? '<button type="button" class="lk" data-f="1">' + T.fg + '</button>' : '') + '</form>';
    var msg = el.querySelector('.msg');
    el.querySelectorAll('.sw button').forEach(function (b) { b.onclick = function () { authUI(b.dataset.m); }; });
    var fg = el.querySelector('[data-f]');
    if (fg) fg.onclick = function () { var e = el.querySelector('#vmce').value.trim(); if (!e) { msg.textContent = T.need; return; } sb.auth.resetPasswordForEmail(e, { redirectTo: window.VMC_APP_URL }).then(function (r) { msg.className = 'msg' + (r.error ? '' : ' ok'); msg.textContent = r.error ? r.error.message : T.sent; }); };
    el.querySelector('form').onsubmit = function (ev) {
      ev.preventDefault();
      var e = el.querySelector('#vmce').value.trim(), p = el.querySelector('#vmcp').value;
      if (!e || !p) { msg.textContent = T.need; return; }
      msg.className = 'msg'; msg.textContent = '…';
      var call = mode === 'up' ? sb.auth.signUp({ email: e, password: p }) : sb.auth.signInWithPassword({ email: e, password: p });
      call.then(function (r) {
        if (r.error) { msg.textContent = mode === 'up' ? r.error.message : T.bad; return; }
        if (!r.data.session) { msg.className = 'msg ok'; msg.textContent = en ? 'Check your email to confirm the account.' : 'Confira seu e-mail para confirmar a conta.'; return; }
        msg.className = 'msg ok'; msg.textContent = mode === 'up' ? T.made : '';
      });
    };
  }
  function newPassUI() {
    var el = document.getElementById('vmcauth') || (authUI('in'), document.getElementById('vmcauth'));
    el.innerHTML = '<form class="bx"><h1>Nova senha</h1><p>Escolha uma senha nova (mínimo 6 caracteres).</p><input id="vmcp" type="password" autocomplete="new-password"><button class="go" type="submit">Salvar</button><div class="msg"></div></form>';
    el.querySelector('form').onsubmit = function (ev) { ev.preventDefault(); sb.auth.updateUser({ password: el.querySelector('#vmcp').value }).then(function (r) { if (r.error) el.querySelector('.msg').textContent = r.error.message; else location.replace(window.VMC_APP_URL); }); };
  }

  function boot(session) {
    if (!session) return;
    if (ME && ME.id === session.user.id) return;
    ME = session.user;
    Promise.all([
      sb.from('trainers').select('user_id').eq('user_id', ME.id).maybeSingle(),
      sb.from('student_links').select('trainer_id,student_id').eq('user_id', ME.id).maybeSingle()
    ]).then(function (r) {
      TRAINER = !!(r[0].data); LINK = r[1].data || null;
      var a = document.getElementById('vmcauth'); if (a) a.remove();
      window.__vmcReady();
    });
  }
  /* atualização: confere se há versão nova publicada e recarrega (o iPhone guarda a página antiga por um tempo) */
  function checkUpdate() {
    if (!window.VMC_BUILD) return;
    fetch(window.VMC_APP_URL + 'index.html?ts=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (t) {
      var m = t.match(/window\.VMC_BUILD="(\d+)"/);
      if (m && m[1] !== window.VMC_BUILD) { try { if (sessionStorage.getItem('vmc-upd') === m[1]) return; sessionStorage.setItem('vmc-upd', m[1]); } catch (e) { } var a = document.activeElement; if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) return; location.replace(window.VMC_APP_URL + '?v=' + m[1]); }
    }).catch(function () { });
  }
  setTimeout(checkUpdate, 4000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkUpdate(); });
  sb.auth.onAuthStateChange(function (ev, session) {
    if (ev === 'PASSWORD_RECOVERY') { newPassUI(); return; }
    if (ev === 'SIGNED_OUT') { location.reload(); return; }
    if (session) boot(session);
  });
  sb.auth.getSession().then(function (r) {
    if (r.data.session) boot(r.data.session);
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { if (!ME) authUI('in'); });
    else authUI('in');
  });
})();

/* instalação: registra o service worker e mostra um botão "Instalar" no Android/Chrome */
(function () {
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {}); } catch (e) {}
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  if (standalone) return;
  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    try { if (localStorage.getItem('vmc-install-x') === '1') return; } catch (e) {}
    var en = (document.documentElement.lang || '').indexOf('en') === 0 || (navigator.language || '').indexOf('pt') !== 0;
    var b = document.createElement('div');
    b.setAttribute('style', 'position:fixed;left:12px;right:12px;bottom:84px;z-index:9999;background:#22262A;color:#fff;border-radius:16px;padding:12px 14px;display:flex;align-items:center;gap:10px;font-family:inherit;box-shadow:0 6px 20px rgba(0,0,0,.25)');
    b.innerHTML = '<img src="icon-192.png" alt="" style="width:36px;height:36px;border-radius:9px"><span style="flex:1;font-size:14px;line-height:1.3"><b>' + (en ? 'Install VMC App' : 'Instalar o VMC App') + '</b><br><span style="color:#C9CACB;font-size:12.5px">' + (en ? 'Opens like an app, with its own icon' : 'Abre como aplicativo, com ícone próprio') + '</span></span><button style="background:#fff;color:#22262A;border:0;border-radius:10px;padding:8px 12px;font-weight:600;font:inherit">' + (en ? 'Install' : 'Instalar') + '</button><button aria-label="x" style="background:none;border:0;color:#C9CACB;font-size:20px;padding:0 4px">×</button>';
    var bt = b.querySelectorAll('button');
    bt[0].onclick = function () { ev.prompt(); ev.userChoice && ev.userChoice.finally(function () { b.remove(); }); };
    bt[1].onclick = function () { try { localStorage.setItem('vmc-install-x', '1'); } catch (e) {} b.remove(); };
    document.body.appendChild(b);
  });
})();
