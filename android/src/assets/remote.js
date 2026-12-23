'use strict';
/* Phone screen. Message names are defined in src/remote/protocol.ts of the TV app. */
(() => {
  const $ = (id) => document.getElementById(id);
  const native = window.NovaNative;
  const localAddress = () => (native ? native.address() : '');

  const TOKENS_KEY = 'novatv_tokens';
  const KIND_LABEL = { movie: 'Film', series: 'Dizi', live: 'Canlı' };
  const KINDS = [['all', 'Tümü'], ['movie', 'Film'], ['series', 'Dizi'], ['live', 'Canlı TV']];
  const STATUS_LABEL = {
    idle: 'Hazırlanıyor', loading: 'Yükleniyor...', buffering: 'Yükleniyor...',
    playing: 'Oynuyor', paused: 'Duraklatıldı', ended: 'Bitti', error: 'Oynatılamadı',
  };

  let socket = null;
  let tvOn = false;
  let authed = false;
  let tvId = '';
  let tvName = 'TV';
  let ready = true;
  let playing = null;
  let tab = 'search';
  let kind = 'all';
  let askedQuery = '';
  let searchTimer = 0;
  let sheet = null; // { type: 'audio' | 'subtitles' | 'episodes', ... }
  let seekHoldUntil = 0;
  let dragging = false;

  const readTokens = () => {
    try { return JSON.parse(localStorage.getItem(TOKENS_KEY)) || {}; } catch { return {}; }
  };
  const writeToken = (token) => {
    const tokens = readTokens();
    if (token) tokens[tvId] = token; else delete tokens[tvId];
    localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  };
  const send = (message) => {
    const text = JSON.stringify(message);
    if (native) native.send(text);
    else if (socket && socket.readyState === WebSocket.OPEN) socket.send(text);
  };
  const player = (op, value) => send({ t: 'player', op, value });

  /** Names come from the IPTV provider, so they are only ever inserted as text */
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const clock = (seconds) => {
    const s = Math.max(0, Math.floor(seconds));
    const pad = (n) => String(n).padStart(2, '0');
    const h = Math.floor(s / 3600);
    return `${h ? `${h}:` : ''}${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  };

  function connect() {
    if (native) {
      window.novaMessage = (text) => handle(JSON.parse(text));
      native.ready();
      return;
    }
    // In a PC browser: talk to android/dev/DevServer.java instead of the app
    const ws = new WebSocket('ws://127.0.0.1:8976/');
    socket = ws;
    ws.onmessage = (event) => handle(JSON.parse(event.data));
    ws.onclose = () => {
      if (socket !== ws) return;
      tvOn = authed = false;
      render();
      setTimeout(connect, 1000);
    };
  }

  function handle(message) {
    switch (message.t) {
      case 'tv':
        tvOn = message.on;
        authed = false;
        if (tvOn) send({ t: 'sync' });
        else { playing = null; closeSheet(); }
        break;
      case 'hello': {
        tvId = message.tvId;
        tvName = message.name;
        const token = readTokens()[tvId];
        if (token) send({ t: 'auth', token });
        break;
      }
      case 'auth':
        authed = message.ok;
        if (!authed) writeToken(null);
        break;
      case 'paired':
        writeToken(message.token);
        authed = true;
        $('code').value = '';
        $('pairError').textContent = '';
        break;
      case 'pairFail':
        $('code').value = '';
        $('pairError').textContent = message.reason === 'closed'
          ? "Önce TV'de Hesaplar & Ayarlar ekranını aç."
          : "Kod yanlış. TV'de yazan güncel kodu gir.";
        break;
      case 'state':
        ready = message.ready;
        playing = message.playing;
        break;
      case 'results':
        if (message.q === askedQuery && message.kind === kind) showResults(message);
        return;
      case 'accountResult':
        $('m3uStatus').textContent = message.message || (message.ok ? 'Hesap eklendi!' : 'Eklenemedi.');
        $('m3uStatus').classList.toggle('error', !message.ok);
        $('m3uStatus').classList.toggle('ok', Boolean(message.ok));
        if (message.ok) {
          $('m3uUrl').value = '';
        }
        return;
      case 'episodes':
        if (sheet && sheet.type === 'episodes' && sheet.id === message.seriesId) {
          sheet.data = message;
          // Start at the season being watched
          const current = message.seasons.find((s) =>
            s.episodes.some((e) => e.watched > 0 && e.watched < 1));
          sheet.season = (current || message.seasons[0] || {}).n;
          renderSheet();
        }
        return;
      default:
        return;
    }
    render();
  }

  // ---- Search ----
  function runSearch() {
    clearTimeout(searchTimer);
    askedQuery = $('query').value.trim();
    if (askedQuery.length < 2) {
      $('results').replaceChildren();
      $('hint').textContent = 'En az 2 harf yaz.';
      return;
    }
    $('hint').textContent = ready ? 'Aranıyor...' : "TV'de liste henüz yüklenmedi.";
    send({ t: 'search', q: askedQuery, kind });
  }

  function makeRow(name, sub, onClick) {
    const row = el('button', 'row plain');
    const text = el('div', 'text');
    text.append(el('div', 'name', name));
    if (sub) text.append(el('div', 'sub', sub));
    row.append(text);
    row.onclick = onClick;
    return row;
  }

  function showResults({ items }) {
    $('hint').textContent = items.length ? '' : 'Sonuç bulunamadı.';
    $('results').replaceChildren(...items.map((item) => {
      const row = makeRow(item.name, item.sub, () => openItem(item));
      row.classList.remove('plain');
      const thumb = el('div', 'thumb');
      if (/^https?:/i.test(item.poster)) {
        const img = el('img', item.kind === 'live' ? 'logo' : '');
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.onerror = () => img.remove();
        img.src = item.poster;
        thumb.append(img);
      }
      row.prepend(thumb);
      row.append(el('span', 'kind', KIND_LABEL[item.kind]));
      return row;
    }));
  }

  function openItem(item) {
    $('query').blur();
    send({ t: 'open', kind: item.kind, id: item.id });
    if (item.kind === 'series') {
      sheet = { type: 'episodes', id: item.id, name: item.name, data: null };
      renderSheet();
    } else {
      setTab('remote');
    }
  }

  // ---- Sheet: tracks and episodes ----
  function closeSheet() {
    sheet = null;
    $('sheet').hidden = true;
  }

  function renderSheet() {
    if (!sheet) return;
    const tabs = [];
    let rows = [];
    if (sheet.type === 'episodes') {
      $('sheetTitle').textContent = sheet.name;
      const { data } = sheet;
      if (!data || data.error || !data.seasons.length) {
        rows = [el('p', 'muted', !data ? 'Bölümler yükleniyor...' : data.error || 'Bölüm bulunamadı.')];
      } else {
        for (const season of data.seasons) {
          const chip = el('button', '', `${season.n}. Sezon`);
          chip.setAttribute('aria-pressed', String(season.n === sheet.season));
          chip.onclick = () => { sheet.season = season.n; renderSheet(); };
          tabs.push(chip);
        }
        const season = data.seasons.find((s) => s.n === sheet.season);
        rows = season.episodes.map((episode) => {
          const row = makeRow(`${episode.n}. ${episode.title}`, '', () => {
            send({ t: 'episode', seriesId: data.seriesId, key: episode.key });
            closeSheet();
            setTab('remote');
          });
          if (episode.watched > 0) {
            const bar = el('div', 'watched');
            bar.style.width = `${Math.min(100, episode.watched * 100)}%`;
            row.firstChild.append(bar);
          }
          return row;
        });
      }
    } else {
      const subtitles = sheet.type === 'subtitles';
      const list = (playing && playing[sheet.type]) || [];
      $('sheetTitle').textContent = subtitles ? 'Altyazı' : 'Dublaj';
      const option = (label, active, index) => {
        const row = makeRow(label, active ? 'Seçili' : '', () => {
          player(subtitles ? 'subtitle' : 'audio', index);
          closeSheet();
        });
        row.classList.toggle('active', active);
        return row;
      };
      rows = list.map((track) => option(track.label, track.active, track.index));
      if (subtitles) rows.unshift(option('Kapalı', list.every((t) => !t.active), null));
    }
    $('sheetTabs').replaceChildren(...tabs);
    $('sheetList').replaceChildren(...rows);
    $('sheet').hidden = false;
  }

  // ---- Screens ----
  function setTab(next) {
    tab = next;
    render();
  }

  function render() {
    $('status').textContent = authed ? tvName : tvOn ? 'Eşleştirme gerekli' : 'Bağlı değil';
    $('status').classList.toggle('on', authed);
    $('connect').hidden = authed;
    $('waiting').hidden = tvOn;
    $('pairing').hidden = !tvOn;
    $('address').textContent = localAddress() || 'Wi-Fi bağlantısı yok';
    $('search').hidden = !authed || tab !== 'search';
    $('remote').hidden = !authed || tab !== 'remote';
    $('tools').hidden = !authed || tab !== 'tools';
    document.querySelector('nav').hidden = !authed;
    document.querySelectorAll('[data-tab]').forEach((button) => {
      if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    $('mini').hidden = !playing || tab === 'remote';
    $('mini').textContent = playing ? `${playing.status === 'paused' ? '❚❚' : '▶'}  ${playing.title}` : '';
    $('player').hidden = !playing;
    $('idle').hidden = Boolean(playing);
    if (playing) renderPlayer();
    else if (sheet && sheet.type !== 'episodes') closeSheet();
  }

  function renderPlayer() {
    const live = playing.kind === 'live';
    $('title').textContent = playing.title;
    $('subtitle').textContent = playing.subtitle;
    $('playState').textContent = playing.error || STATUS_LABEL[playing.status] || '';
    $('playState').classList.toggle('error', Boolean(playing.error));
    const poster = $('poster');
    if (poster.dataset.src !== playing.poster) {
      poster.dataset.src = playing.poster;
      poster.hidden = !/^https?:/i.test(playing.poster);
      if (!poster.hidden) poster.src = playing.poster;
    }
    $('timeline').hidden = live || !playing.duration;
    document.querySelectorAll('[data-seek]').forEach((b) => { b.hidden = live; });
    $('channelUp').hidden = $('channelDown').hidden = !live;
    $('toggle').textContent = playing.error ? '↻' : playing.status === 'paused' ? '▶' : '❚❚';
    $('audio').disabled = !playing.audio.length;
    $('subs').disabled = !playing.subtitles.length;
    $('next').hidden = !playing.hasNext;
    if (!dragging && Date.now() > seekHoldUntil) {
      $('seek').max = playing.duration;
      $('seek').value = playing.position;
      $('pos').textContent = clock(playing.position);
    }
    $('dur').textContent = clock(playing.duration);
  }

  // ---- Buttons ----
  $('pairing').onsubmit = (event) => {
    event.preventDefault();
    const code = $('code').value.trim();
    if (/^\d{6}$/.test(code)) send({ t: 'pair', code });
    else $('pairError').textContent = 'Kod 6 rakamdan oluşur.';
  };
  $('m3uForm').onsubmit = (event) => {
    event.preventDefault();
    const name = $('m3uName').value.trim() || 'IPTV Hesabım';
    const m3uUrl = $('m3uUrl').value.trim();
    if (!m3uUrl) {
      $('m3uStatus').textContent = 'Lütfen M3U veya Xtream linkini yapıştır.';
      $('m3uStatus').classList.add('error');
      return;
    }
    $('m3uStatus').textContent = "TV'ye gönderiliyor...";
    $('m3uStatus').classList.remove('error', 'ok');
    send({ t: 'addAccount', name, m3uUrl });
  };
  $('textForm').onsubmit = (event) => {
    event.preventDefault();
    const text = $('tvText').value;
    if (!text.trim()) return;
    send({ t: 'typeText', text });
    $('tvText').value = '';
  };
  $('searchForm').onsubmit = (event) => {
    event.preventDefault();
    $('query').blur();
    runSearch();
  };
  $('query').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 400);
  };
  $('kinds').append(...KINDS.map(([value, label]) => {
    const chip = el('button', '', label);
    chip.setAttribute('aria-pressed', String(value === kind));
    chip.onclick = () => {
      kind = value;
      [...$('kinds').children].forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      runSearch();
    };
    return chip;
  }));

  document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
  $('mini').onclick = () => setTab('remote');
  document.querySelectorAll('[data-key]').forEach((b) => {
    b.onclick = () => send({ t: 'key', k: b.dataset.key });
  });
  document.querySelectorAll('[data-seek]').forEach((b) => {
    b.onclick = () => player('seekBy', Number(b.dataset.seek));
  });
  $('toggle').onclick = () => player(playing && playing.error ? 'retry' : 'toggle');
  $('channelUp').onclick = () => player('channel', 1);
  $('channelDown').onclick = () => player('channel', -1);
  $('next').onclick = () => player('next');
  $('stop').onclick = () => send({ t: 'stop' });
  $('audio').onclick = () => { sheet = { type: 'audio' }; renderSheet(); };
  $('subs').onclick = () => { sheet = { type: 'subtitles' }; renderSheet(); };
  $('sheetClose').onclick = closeSheet;
  $('sheet').onclick = (event) => { if (event.target === $('sheet')) closeSheet(); };

  $('seek').oninput = () => {
    dragging = true;
    $('pos').textContent = clock($('seek').value);
  };
  $('seek').onchange = () => {
    dragging = false;
    // The TV reports the old position until it has finished jumping
    seekHoldUntil = Date.now() + 1500;
    player('seekTo', Number($('seek').value));
  };
  $('poster').onerror = () => { $('poster').hidden = true; };

  /** Called by the Android back button; false lets the app go to the background */
  window.novaBack = () => {
    if (sheet) { closeSheet(); return true; }
    if (authed && tab !== 'search') { setTab('search'); return true; }
    return false;
  };

  // The TV may have moved on while the phone was locked
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && tvOn) send({ t: 'sync' });
  });

  $('hint').textContent = 'En az 2 harf yaz.';
  render();
  connect();
})();
