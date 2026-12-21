'use strict';
(() => {
  const $app = document.getElementById('app');
  const $banner = document.getElementById('banner');
  const $toast = document.getElementById('toast');

  const SUIT = { S: '♠', D: '♦', C: '♣', H: '♥' };
  const SUIT_NAME = { S: 'Spades', D: 'Diamonds', C: 'Clubs', H: 'Hearts' };
  const COLORS = ['#e8c872', '#7fc8a9', '#8fb4ff', '#f29e8e', '#c9a6f0', '#f2c27b', '#8ad3e6', '#d7e58a'];
  const canHover = window.matchMedia('(hover: hover)').matches;
  // Keep in sync with AVATARS in server.js
  const AVATARS = ['🦊', '🐼', '🐯', '🦁', '🐸', '🐙', '🦄', '🐧', '🐨', '🐵', '🦉', '🐢', '🐳', '🦋', '🐝', '🐺', '🦖', '🐰', '🐮', '🐷', '🐔', '🦈', '🦜', '🐲'];
  const DEAL_LABEL = { same: 'Same each game', up: 'Increasing', down: 'Decreasing' };

  // Mirrors buildPlan in game.js, only used to preview the plan in the lobby.
  const maxHand = (n) => Math.floor(52 / Math.max(2, n));
  const RANK_LBL = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  // Cards taken out with n players when the host keeps the lowest cards out (2s first; clubs, diamonds, spades, hearts).
  function removedLowest(n) {
    const out = 52 - n * maxHand(n);
    const list = [];
    for (let r = 0; r < 13 && list.length < out; r++) for (const su of ['C', 'D', 'S', 'H']) if (list.length < out) list.push(RANK_LBL[r] + SUIT[su]);
    return list;
  }
  function previewPlan(n, games, dealing) {
    const max = maxHand(n);
    const plan = [];
    if (dealing === 'up') for (let i = 0; i < games; i++) plan.push(Math.min(max, 1 + i));
    else if (dealing === 'down') { const start = Math.min(games, max); for (let i = 0; i < games; i++) plan.push(Math.max(1, start - i)); }
    else for (let i = 0; i < games; i++) plan.push(max);
    return plan;
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  /* ------------------------------ sound ------------------------------ */
  // Everything is synthesised with the Web Audio API, so there are no sound files to download.
  // Browsers only allow audio after a click or tap, so the context is created on the first gesture.
  const audio = (() => {
    let ctx = null, musicBus = null, sfxBus = null, echoIn = null;
    let musicOn = store.get('jd-music') !== false; // per browser, so each player decides for themselves
    let sfxOn = store.get('jd-sfx') !== false;
    let wanted = false; // a game is on screen
    let timer = null, nextBeat = 0, beat = 0;
    const BEAT = 0.62; // slow and calm
    const CHORDS = [
      { root: 110.0, tones: [220.0, 261.63, 329.63] },  // A minor
      { root: 87.31, tones: [174.61, 220.0, 261.63] },  // F
      { root: 130.81, tones: [261.63, 329.63, 392.0] }, // C
      { root: 98.0, tones: [196.0, 246.94, 293.66] },   // G
    ];

    // iOS keeps Web Audio silent while the phone's silent switch is on, unless a media element is playing.
    // A looping silent clip switches the page to the "media" channel so music and chimes are heard.
    let keep = null;
    function silentClip() {
      const rate = 8000, n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      let bin = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
      return 'data:audio/wav;base64,' + btoa(bin);
    }
    function mediaChannel() {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      try {
        if (!keep) { keep = new Audio(silentClip()); keep.loop = true; keep.setAttribute('playsinline', ''); keep.volume = 0.01; }
        if (keep.paused) { const pr = keep.play(); if (pr && pr.catch) pr.catch(() => {}); }
      } catch {}
    }
    // run fn once the audio context is really running (resume() is asynchronous)
    function whenRunning(fn) {
      if (!init()) return;
      if (ctx.state === 'running') { fn(); return; }
      try { ctx.resume().then(() => { if (ctx.state === 'running') fn(); }).catch(() => {}); } catch {}
    }

    function init() {
      if (ctx) { if (ctx.state !== 'running') { try { ctx.resume().catch(() => {}); } catch {} } return ctx; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      ctx.onstatechange = () => apply();
      const master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
      sfxBus = ctx.createGain();
      sfxBus.connect(master);
      musicBus = ctx.createGain();
      musicBus.gain.value = 0;
      musicBus.connect(master);
      // a soft echo gives the music some space
      const delay = ctx.createDelay(1.0);
      delay.delayTime.value = BEAT * 0.75;
      const fb = ctx.createGain();
      fb.gain.value = 0.35;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800;
      echoIn = ctx.createGain();
      echoIn.gain.value = 0.5;
      echoIn.connect(delay);
      delay.connect(lp);
      lp.connect(fb);
      fb.connect(delay);
      lp.connect(musicBus);
      return ctx;
    }

    function tone(dest, freq, t, dur, type, peak, attack, also) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g);
      g.connect(dest);
      if (also) g.connect(also);
      o.start(t);
      o.stop(t + dur + 0.05);
    }

    function schedule() {
      if (!ctx || ctx.state !== 'running') return;
      while (nextBeat < ctx.currentTime + 1.5) {
        const chord = CHORDS[Math.floor(beat / 8) % CHORDS.length];
        if (beat % 8 === 0) {
          chord.tones.forEach((f) => tone(musicBus, f, nextBeat, BEAT * 9, 'triangle', 0.03, 1.6));
          tone(musicBus, chord.root, nextBeat, BEAT * 9, 'sine', 0.045, 1.2);
        }
        if (Math.random() < 0.55) {
          const f = chord.tones[Math.floor(Math.random() * 3)] * (Math.random() < 0.8 ? 2 : 4);
          tone(musicBus, f, nextBeat, BEAT * 3, 'sine', 0.026, 0.03, echoIn);
        }
        beat++;
        nextBeat += BEAT;
      }
    }

    function apply() {
      if (!ctx) return;
      const on = wanted && musicOn;
      musicBus.gain.cancelScheduledValues(ctx.currentTime);
      musicBus.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, 0.8);
      if (on && !timer) {
        nextBeat = Math.max(nextBeat, ctx.currentTime + 0.1);
        timer = setInterval(schedule, 250);
        schedule();
      } else if (!on && timer) {
        setTimeout(() => { if (!(wanted && musicOn) && timer) { clearInterval(timer); timer = null; } }, 3500);
      }
    }

    return {
      music: () => musicOn,
      sfx: () => sfxOn,
      // must be called from inside a tap or key press: mobile browsers only allow sound after one
      unlock() {
        mediaChannel();
        if (!init()) return;
        try { const b = ctx.createBuffer(1, 1, 22050), src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); src.start(0); } catch {}
        try { ctx.resume().then(apply).catch(() => {}); } catch {}
        apply();
      },
      setWanted(b) { wanted = !!b; apply(); },
      wantedNow: () => wanted,
      toggleMusic() { musicOn = !musicOn; store.set('jd-music', musicOn); this.unlock(); return musicOn; },
      toggleSfx() { sfxOn = !sfxOn; store.set('jd-sfx', sfxOn); this.unlock(); if (sfxOn) this.chime(); return sfxOn; },
      // your turn to bid or to lead
      chime() {
        if (!sfxOn) return;
        whenRunning(() => {
          const t = ctx.currentTime + 0.02;
          tone(sfxBus, 659.25, t, 0.55, 'sine', 0.22, 0.01);
          tone(sfxBus, 880.0, t + 0.17, 0.8, 'sine', 0.22, 0.01);
          tone(sfxBus, 1318.5, t + 0.17, 0.5, 'sine', 0.06, 0.01);
        });
      },
      // final standings
      fanfare() {
        if (!sfxOn) return;
        whenRunning(() => {
          const t = ctx.currentTime + 0.05;
          [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(sfxBus, f, t + i * 0.16, 0.55, 'triangle', 0.2, 0.01));
          [523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(sfxBus, f, t + 0.75, 1.9, 'triangle', 0.11, 0.02));
          tone(sfxBus, 261.63, t + 0.75, 1.9, 'sine', 0.14, 0.02);
        });
      },
    };
  })();
  // iOS only counts touchend / click as a "user gesture" for audio; touchstart and pointerdown do not unlock it.
  ['touchend', 'pointerup', 'click', 'keydown'].forEach((ev) => window.addEventListener(ev, () => audio.unlock(), { passive: true, capture: true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) audio.setWanted(audio.wantedNow ? audio.wantedNow() : true); });

  /* ------------------------------ state ------------------------------ */
  let ws = null;
  let state = null; // last 'room' message
  let screen = 'home'; // home | room
  let selected = null;
  let lastRoundKey = null;
  let dealAnim = false;
  const VERSION = (document.querySelector('meta[name=app-version]') || {}).content || '';
  const screenInfo = () => `${document.documentElement.clientWidth}×${window.innerHeight}`;
  let bidVal = null, bidKey = null; // the number shown in the bid box
  // the legal bid closest to v (ties go down)
  function nearestLegal(ok, v, hi) {
    for (let d = 0; d <= hi; d++) { if (ok.has(v - d)) return v - d; if (ok.has(v + d)) return v + d; }
    return 0;
  }
  let showScores = false;
  let dismissedRoundEnd = null;
  let retry = 0;
  let countdownTimer = null;
  let alertKey = null; // which of my turns I have already been alerted about
  let endKey = null; // whether the winners fanfare has played
  let myAvatar = store.get('jd-avatar');
  if (!AVATARS.includes(myAvatar)) myAvatar = AVATARS[Math.floor(Math.random() * AVATARS.length)];
  // sweep: after a hand is won its cards slide to the winner
  let sweepKey = null;
  let sweepGo = false;
  let sweepTimer = null;
  const SWEEP_DELAY = 1000;

  /* ------------------------------ socket ------------------------------ */
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}`);
    ws.onopen = () => {
      retry = 0;
      $banner.hidden = true;
      const s = store.get('jd-session');
      if (s) send({ type: 'rejoin', code: s.code, token: s.token });
    };
    ws.onclose = () => {
      $banner.hidden = false;
      setTimeout(connect, Math.min(4000, 500 + retry++ * 500));
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }

  function send(msg) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  let pendingCode = null;
  function onMessage(m) {
    switch (m.type) {
      case 'joined':
        store.set('jd-session', { code: m.code, token: m.token });
        pendingCode = m.code;
        break;
      case 'room':
        applyRoom(m);
        break;
      case 'rejoinFailed':
        store.del('jd-session');
        state = null;
        screen = 'home';
        render();
        refreshSettings();
        break;
      case 'kicked':
      case 'left':
        store.del('jd-session');
        state = null;
        screen = 'home';
        render();
        refreshSettings();
        if (m.type === 'kicked') toast('You were removed from the room');
        break;
      case 'error':
        toast(m.message);
        break;
    }
  }

  function applyRoom(m) {
    const g = m.game;
    if (g) {
      const key = `${g.round}:${g.handSize}`;
      if (key !== lastRoundKey) {
        lastRoundKey = key;
        dealAnim = true;
        dismissedRoundEnd = null;
      }
      if (g.phase !== 'playing' || !g.legalPlays.includes(selected)) selected = null;
    } else {
      lastRoundKey = null;
      selected = null;
      showScores = false;
    }
    state = m;
    screen = 'room';
    render();
    refreshSettings();
  }

  function toast(text) {
    $toast.textContent = text;
    $toast.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => $toast.classList.remove('show'), 3200);
  }

  /* ------------------------------ helpers ------------------------------ */
  const initial = (name) => (String(name).trim()[0] || '?').toUpperCase();
  const avatar = (i, name, emoji) => `<span class="av" style="background:${COLORS[i % COLORS.length]}">${emoji ? esc(emoji) : esc(initial(name))}</span>`;

  const miniCard = (c, won) => {
    const r = c[0] === 'T' ? '10' : c[0];
    const red = c[1] === 'D' || c[1] === 'H';
    return `<span class="mc${red ? ' red' : ''}${won ? ' won' : ''}">${r}${SUIT[c[1]]}</span>`;
  };

  // Simple line icons. Each button shows only its icon; the name appears when you hover or focus it.
  const ICON = {
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.2 9.3a2.8 2.8 0 1 1 4 2.5c-.8.45-1.2 1-1.2 1.9"/><circle cx="12" cy="17.2" r=".7" fill="currentColor"/>',
    music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21a2 2 0 0 0 4 0"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
    leave: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
  };
  const svgIcon = (name, slash) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}${slash ? '<path class="slash" d="M3 3l18 18"/>' : ''}</svg>`;
  const ibtn = (id, icon, tip, cls = '', slash = false, pressed) =>
    `<button class="ibtn${cls}" id="${id}" data-tip="${tip}" aria-label="${tip}"${pressed === undefined ? '' : ` aria-pressed="${pressed}"`}>${svgIcon(icon, slash)}</button>`;

  function utilButtons({ settings = false } = {}) {
    const m = audio.music(), x = audio.sfx();
    return (settings ? ibtn('settingsBtn', 'gear', 'Game settings') : '') +
      ibtn('rulesBtn', 'help', 'How to play') +
      ibtn('musicBtn', 'music', `Music: ${m ? 'on' : 'off'}`, m ? ' on' : ' off', true, m) +
      ibtn('sfxBtn', 'bell', `Sounds: ${x ? 'on' : 'off'}`, x ? ' on' : ' off', true, x);
  }

  const slimBar = (opts) => `<div class="topbar slim"><span class="brand">Judge<span>ment</span></span><span class="grow"></span><div class="tb-right">${utilButtons(opts)}</div></div>`;

  function wireUtil() {
    const r = document.getElementById('rulesBtn');
    if (r) r.onclick = openRules;
    const g = document.getElementById('settingsBtn');
    if (g) g.onclick = openSettings;
    const paint = (id, on, word) => {
      const b = document.getElementById(id);
      if (!b) return;
      b.classList.toggle('on', on);
      b.classList.toggle('off', !on);
      b.setAttribute('aria-pressed', String(on));
      b.dataset.tip = `${word}: ${on ? 'on' : 'off'}`;
      b.setAttribute('aria-label', b.dataset.tip);
    };
    const m = document.getElementById('musicBtn');
    if (m) m.onclick = () => paint('musicBtn', audio.toggleMusic(), 'Music');
    const x = document.getElementById('sfxBtn');
    if (x) x.onclick = () => paint('sfxBtn', audio.toggleSfx(), 'Sounds');
  }

  /* ------------------------------ game settings (top bar button) ------------------------------ */
  function settingsHTML() {
    const s = state;
    const st = s.settings;
    const n = s.members.length;
    const max = maxHand(n);
    const plan = previewPlan(n, st.games, st.dealing);
    const rm = removedLowest(n);
    const rmText = rm.length === 0 ? `All 52 cards are used with ${n} players.` : st.removal === 'random' ? `${rm.length} random card${rm.length === 1 ? ' is' : 's are'} left out each game.` : `${rm.length} lowest card${rm.length === 1 ? '' : 's'} left out: <b>${rm.join(' ')}</b>`;
    const editable = s.hostId === s.you && !s.started;
    if (!editable) {
      return `<div class="settings"><p class="set-note" style="margin:0"><b>${st.games}</b> game${st.games === 1 ? '' : 's'} · ${esc(DEAL_LABEL[st.dealing])}<br>
        Cards per game: <b>${esc(planText(plan))}</b><br>${rmText}<br>Hook rule: <b>${st.hook ? 'on' : 'off'}</b></p></div>
        <p class="sub" style="margin:12px 0 0">${s.started ? 'Settings are locked while a game is in progress.' : 'Only the host can change the settings.'}</p>`;
    }
    return `<div class="settings">
        <div class="set-row"><span class="set-lbl">Games to play</span>${stepper('gamesIn', st.games, 1, 60)}</div>
        <div class="set-row"><span class="set-lbl">Cards dealt each game</span>
          <div class="seg" role="group" aria-label="Dealing">${['same', 'up', 'down'].map((d) => `<button class="${st.dealing === d ? 'on' : ''}" data-deal="${d}">${DEAL_LABEL[d]}</button>`).join('')}</div></div>
        <div class="set-row"><span class="set-lbl">Cards left over after dealing</span>
          <div class="seg" role="group" aria-label="Left over cards">${[['lowest', 'Remove lowest'], ['random', 'Remove random']].map(([k, l]) => `<button class="${st.removal === k ? 'on' : ''}" data-removal="${k}">${l}</button>`).join('')}</div></div>
        <p class="set-note">With ${n} player${n === 1 ? '' : 's'} up to ${max} cards each can be dealt (${n * max} of 52 cards).<br>${rmText}<br>Cards per game: <b>${esc(planText(plan))}</b></p>
        <label class="toggle"><input type="checkbox" id="hookBox" ${st.hook ? 'checked' : ''}>
          <span>Hook rule<small>The last bidder can't make the total bids equal the number of cards dealt, so someone always misses.</small></span></label>
      </div>`;
  }

  function wireSettings(root) {
    const s = state;
    if (!(s.hostId === s.you && !s.started)) return;
    const num = (id, key, lo, hi) => {
      const el = root.querySelector('#' + id);
      if (!el) return;
      el.onchange = () => {
        const v = Math.max(lo, Math.min(hi, Math.floor(Number(el.value)) || lo));
        el.value = v;
        send({ type: 'settings', [key]: v });
      };
    };
    num('gamesIn', 'games', 1, 60);
    root.querySelectorAll('[data-step]').forEach((b) => (b.onclick = () => {
      const el = root.querySelector('#' + b.dataset.step);
      const key = 'games';
      const lo = Number(el.min), hi = Number(el.max);
      send({ type: 'settings', [key]: Math.max(lo, Math.min(hi, (Number(el.value) || lo) + Number(b.dataset.d))) });
    }));
    root.querySelectorAll('[data-removal]').forEach((b) => (b.onclick = () => send({ type: 'settings', removal: b.dataset.removal })));
    root.querySelectorAll('[data-deal]').forEach((b) => (b.onclick = () => send({ type: 'settings', dealing: b.dataset.deal })));
    const hook = root.querySelector('#hookBox');
    if (hook) hook.onchange = (e) => send({ type: 'settings', hook: e.target.checked });
  }

  function fillSettings() {
    const body = document.getElementById('settingsBody');
    if (!body || !state) return;
    // keep what the host is typing if the room refreshes under them
    const act = document.activeElement;
    const keep = act && body.contains(act) && act.id === 'gamesIn' ? { id: act.id, value: act.value, pos: act.selectionStart } : null;
    body.innerHTML = settingsHTML();
    wireSettings(body);
    if (keep) {
      const el = body.querySelector('#' + keep.id);
      if (el) { el.value = keep.value; el.focus(); try { el.setSelectionRange(keep.pos, keep.pos); } catch {} }
    }
  }

  function refreshSettings() {
    const ov = document.getElementById('settingsOverlay');
    if (!ov) return;
    if (!state) ov.remove();
    else fillSettings();
  }

  function openSettings() {
    if (!state || document.getElementById('settingsOverlay')) return;
    const el = document.createElement('div');
    el.className = 'overlay';
    el.id = 'settingsOverlay';
    el.innerHTML = `<div class="modal narrow-modal" role="dialog" aria-modal="true" aria-label="Game settings">
      <h2>Game settings</h2><p class="sub">Room ${esc(state.code)}</p><div id="settingsBody"></div>
      <div class="actions"><button class="btn primary" id="settingsClose">Done</button></div></div>`;
    document.body.appendChild(el);
    const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    el.querySelector('#settingsClose').onclick = close;
    document.addEventListener('keydown', onKey);
    fillSettings();
  }

  function openRules() {
    if (document.getElementById('rulesOverlay')) return;
    const el = document.createElement('div');
    el.className = 'overlay';
    el.id = 'rulesOverlay';
    el.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="How to play">
      <h2>How to play</h2><p class="sub">Judgement, also known as Oh Hell. 2 to 8 players.</p>
      <ol class="rules-list">
        <li><b>The deal.</b> One standard deck, Ace high. Everyone gets as many cards as the deck allows (with 5 players: 10 each). The cards left over are taken out: by default the lowest ones (2s first), so the high cards stay in play, or random cards if the host prefers. The host also chooses how many games to play and whether the number of cards dealt stays the same, goes up or goes down from game to game.</li>
        <li><b>Trump.</b> One suit is trump in each game, rotating ♠ ♦ ♣ ♥.</li>
        <li><b>Bidding.</b> Look at your cards and bid how many hands you think you will win, using the − and + buttons or by typing a number (0 up to the cards in your hand), then press Bid. A hand is one card from every player.</li>
        <li><b>Playing.</b> The player left of the dealer leads the first hand. Everyone must follow the suit led if they can. The highest trump wins the hand, or if no trump was played, the highest card of the suit led. The winner leads the next hand and the cards slide over to them.</li>
        <li><b>Scoring.</b> Win exactly the number of hands you bid and score <b>10 × your bid</b>, except a bid of 0 scores <b>10</b> and a bid of 1 scores <b>15</b>. Miss your bid by even one hand and you score 0.</li>
        <li><b>Hook rule</b> (if the host turns it on). The last player to bid cannot make the total bids equal the number of cards dealt, so somebody always misses.</li>
        <li><b>Winning.</b> After the last game the highest total score wins.</li>
      </ol>
      <table class="grid mini-table"><thead><tr><th>Bid</th><th>0</th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead>
        <tbody><tr><td>Points if you hit it</td><td>10</td><td>15</td><td>20</td><td>30</td><td>40</td><td>50</td></tr></tbody></table>
      <p class="sub" style="margin-top:12px">Sounds: you hear a chime when it is your turn to bid or lead, and a fanfare at the final standings. Music and sounds can be switched off with the buttons in the top bar. Those choices only affect you.</p>
      <p class="ver">Version ${esc(VERSION)} · screen ${screenInfo()}</p>
      <div class="actions"><button class="btn primary" id="rulesClose">Got it</button></div></div>`;
    document.body.appendChild(el);
    const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    el.querySelector('#rulesClose').onclick = close;
    document.addEventListener('keydown', onKey);
    el.querySelector('#rulesClose').focus();
  }

  function cardHTML(c, extra = '', style = '') {
    const r = c[0] === 'T' ? '10' : c[0];
    const s = c[1];
    const red = s === 'D' || s === 'H' ? ' red' : '';
    return `<div class="card${red} ${extra}" data-card="${c}" style="${style}" aria-label="${r} of ${SUIT_NAME[s]}">
      <div class="corner tl">${r}<i>${SUIT[s]}</i></div>
      <div class="pip">${SUIT[s]}</div>
      <div class="corner br">${r}<i>${SUIT[s]}</i></div></div>`;
  }

  /* ------------------------------ views ------------------------------ */
  function render() {
    clearInterval(countdownTimer);
    if (screen === 'home' || !state || !state.started) {
      audio.setWanted(false);
      endKey = null;
      alertKey = null;
      return screen === 'home' || !state ? renderHome() : renderLobby();
    }
    renderGame();
  }

  function renderHome() {
    const params = new URLSearchParams(location.search);
    const prevName = store.get('jd-name') || '';
    const prefill = (params.get('room') || '').toUpperCase().slice(0, 4);
    $app.innerHTML = `
      <div class="page">${slimBar()}<div class="center-page"><div class="panel">
        <h1 class="logo">Judge<span>ment</span></h1>
        <div class="suits">♠ <span class="red">♦</span> ♣ <span class="red">♥</span></div>
        <div class="field"><label for="nameIn">Your name</label>
          <input id="nameIn" type="text" maxlength="14" autocomplete="nickname" value="${esc(prevName)}" placeholder="e.g. John"></div>
        <div class="field"><label>Your avatar</label>
          <div class="avgrid" id="avPick">${AVATARS.map((a) => `<button type="button" class="avbtn${a === myAvatar ? ' sel' : ''}" data-av="${a}" aria-label="Avatar ${a}">${a}</button>`).join('')}</div></div>
        <button class="btn primary" id="createBtn" style="width:100%">Create a room</button>
        <div class="divider">or join friends</div>
        <div class="row">
          <input id="codeIn" type="text" maxlength="4" placeholder="CODE" value="${esc(prefill)}" autocomplete="off" autocapitalize="characters">
          <button class="btn" id="joinBtn">Join</button>
        </div>
        <p class="ver">Version ${esc(VERSION)}</p>
      </div></div></div>`;
    wireUtil();
    const nameIn = document.getElementById('nameIn');
    const codeIn = document.getElementById('codeIn');
    $app.querySelectorAll('#avPick .avbtn').forEach((b) => {
      b.onclick = () => {
        myAvatar = b.dataset.av;
        store.set('jd-avatar', myAvatar);
        $app.querySelectorAll('#avPick .avbtn').forEach((x) => x.classList.toggle('sel', x === b));
      };
    });
    const name = () => {
      const v = nameIn.value.trim();
      if (!v) { toast('Please enter your name'); nameIn.focus(); return null; }
      store.set('jd-name', v);
      return v;
    };
    document.getElementById('createBtn').onclick = () => { const n = name(); if (n) send({ type: 'create', name: n, avatar: myAvatar }); };
    const join = () => {
      const n = name(); if (!n) return;
      if (codeIn.value.trim().length < 4) { toast('Enter the 4-letter room code'); codeIn.focus(); return; }
      send({ type: 'join', name: n, code: codeIn.value, avatar: myAvatar });
    };
    document.getElementById('joinBtn').onclick = join;
    codeIn.onkeydown = (e) => { if (e.key === 'Enter') join(); };
    nameIn.onkeydown = (e) => { if (e.key === 'Enter') (codeIn.value ? join() : document.getElementById('createBtn').click()); };
    if (prefill && prevName) codeIn.focus();
  }

  function stepper(id, value, min, max) {
    return `<div class="stepper"><button class="btn small" data-step="${id}" data-d="-1" aria-label="Decrease">−</button>
      <input id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${value}">
      <button class="btn small" data-step="${id}" data-d="1" aria-label="Increase">+</button></div>`;
  }

  function planText(plan) {
    const shown = plan.slice(0, 14).join(', ');
    return plan.length > 14 ? `${shown}, … (${plan.length} games)` : shown;
  }

  function renderLobby() {
    const s = state;
    const isHost = s.hostId === s.you;
    const n = s.members.length;
    const st = s.settings;
    const link = `${location.origin}/?room=${s.code}`;

    $app.innerHTML = `
      <div class="page">${slimBar({ settings: true })}<div class="center-page"><div class="panel lobby">
        <div class="lobby-grid">
          <div class="lcol">
            <div class="code-box">
              <div class="hint">Room code</div>
              <div class="code">${esc(s.code)}</div>
              <button class="btn small" id="copyBtn">Copy invite link</button>
            </div>
            <p class="count">${n} of 8 players · need at least 2</p>
            <ul class="members">
              ${s.members.map((m, i) => `
                <li class="member">${avatar(i, m.name, m.avatar)}<span class="nm">${esc(m.name)}${m.id === s.you ? ' (you)' : ''}</span>
                  ${m.id === s.hostId ? '<span class="tag">host</span>' : ''}${m.bot ? '<span class="tag">bot</span>' : ''}
                  ${isHost && m.id !== s.you ? `<button class="btn small danger" data-kick="${m.id}" aria-label="Remove ${esc(m.name)}">Remove</button>` : ''}
                </li>`).join('')}
            </ul>
          </div>
          <div class="rcol">
            <div class="field"><label>Your avatar</label>
              <div class="avgrid" id="avPick">${AVATARS.map((a) => {
                const owner = s.members.find((m) => m.avatar === a);
                const mine = owner && owner.id === s.you;
                const taken = owner && !mine;
                return `<button class="avbtn${mine ? ' sel' : ''}" data-av="${a}" ${taken ? 'disabled' : ''} aria-label="Avatar ${a}">${a}</button>`;
              }).join('')}</div></div>
            <p class="set-note summary"><b>${st.games}</b> game${st.games === 1 ? '' : 's'} · ${esc(DEAL_LABEL[st.dealing])} · hook rule ${st.hook ? 'on' : 'off'}<br>
              ${isHost ? 'Change these with the gear button at the top right.' : 'Waiting for the host to start. The host sets the game settings.'}</p>
            ${isHost ? `<div class="row" style="margin:6px 0 10px">
                <button class="btn" id="botBtn" ${n >= 8 ? 'disabled' : ''}>Add a bot</button>
                <button class="btn primary" id="startBtn" ${n < 2 ? 'disabled' : ''}>Start game</button>
              </div>` : ''}
            <button class="btn small" id="leaveBtn" style="width:100%">Leave room</button>
          </div>
        </div>
      </div></div></div>`;
    wireUtil();

    document.getElementById('copyBtn').onclick = async () => {
      try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { toast(link); }
    };
    document.getElementById('leaveBtn').onclick = () => send({ type: 'leave' });
    $app.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = () => send({ type: 'kick', id: b.dataset.kick })));
    $app.querySelectorAll('#avPick .avbtn').forEach((b) => (b.onclick = () => {
      myAvatar = b.dataset.av;
      store.set('jd-avatar', myAvatar);
      send({ type: 'setAvatar', avatar: myAvatar });
    }));
    if (isHost) {
      document.getElementById('botBtn').onclick = () => send({ type: 'addBot' });
      document.getElementById('startBtn').onclick = () => send({ type: 'start' });
    }
  }

  function seatPos(rel, n) {
    const a = (Math.PI / 2) + (rel * 2 * Math.PI) / n;
    const rx = document.documentElement.clientWidth < 700 ? 35 : 43; // phones: tiles are narrow, so the ring can sit nearer the screen edges
    return { x: 50 + rx * Math.cos(a), y: 50 + 42 * Math.sin(a), cos: Math.cos(a), sin: Math.sin(a) };
  }

  // Put each "last hand" beside its winner, always on a side that is no closer to the middle of the table
  // than the player's tile (left, right, above or below), and fully on screen.
  function placeLastHands() {
    const table = document.querySelector('.table');
    if (!table) return;
    const tr = table.getBoundingClientRect();
    const cx = tr.left + tr.width / 2, cy = tr.top + tr.height / 2;
    const wr = (table.parentElement || table).getBoundingClientRect(); // the felt area: the hand must stay inside it
    const gap = 6;
    document.querySelectorAll('.lasthand').forEach((lh) => {
      const sr = lh.parentElement.getBoundingClientRect();
      lh.className = 'lasthand measure';
      const w = lh.offsetWidth, h = lh.offsetHeight;
      const sx = sr.left + sr.width / 2, sy = sr.top + sr.height / 2;
      const d0 = Math.hypot(sx - cx, sy - cy);
      const cand = {
        right: [sr.right + gap, sy - h / 2],
        left: [sr.left - gap - w, sy - h / 2],
        up: [sx - w / 2, sr.top - gap - h],
        down: [sx - w / 2, sr.bottom + gap],
      };
      let best = null;
      for (const [dir, [x, y]] of Object.entries(cand)) {
        const gain = Math.hypot(x + w / 2 - cx, y + h / 2 - cy) - d0;       // >= 0: not closer to the middle
        const out = Math.max(0, wr.left + 2 - x) + Math.max(0, x + w - (wr.right - 2)) + Math.max(0, wr.top + 2 - y) + Math.max(0, y + h - (wr.bottom - 2));
        const score = (gain >= -1 ? 0 : 1000 + -gain) + out * 10 - gain / 1000;
        if (!best || score < best.score) best = { dir, score };
      }
      lh.className = 'lasthand ' + best.dir;
    });
  }

  function renderGame() {
    const s = state;
    const g = s.game;
    const n = g.n;
    const you = g.you;
    const isHost = s.hostId === s.you;
    const players = g.players;
    const trumpRed = g.trump === 'D' || g.trump === 'H';
    const narrow = document.documentElement.clientWidth < 700;
    const short = window.innerHeight < 500; // a phone held sideways

    // seats
    const seats = players.map((p, i) => {
      const rel = (i - you + n) % n;
      const pos = seatPos(rel, n);
      const isTurn = g.turn === i;
      const isWin = g.resolving && g.winner === i;
      let st;
      if (p.bid === null) st = g.phase === 'bidding' ? (isTurn ? 'Bidding…' : 'Not bid yet') : 'Bid —';
      else {
        const cls = p.tricks === p.bid ? 'hit' : p.tricks > p.bid ? 'over' : '';
        st = `Bid <b>${p.bid}</b> · Won <b class="${cls}">${p.tricks}</b>`;
      }
      // the last hand sits beside whoever won it; placeLastHands() picks the side once the tiles are on screen
      let lastHand = '';
      if (g.lastTrick && g.lastTrick.winner === i) {
        lastHand = `<div class="lasthand" title="Last hand, won by ${esc(p.name)}"><span class="lh-lbl">Last hand</span><span class="lh-cards">${g.lastTrick.cards.map((t) => miniCard(t.card, t.seat === i)).join('')}</span></div>`;
      }
      return `<div class="seat${(narrow && (n >= 5 || document.documentElement.clientWidth < 380)) || short ? ' compact' : ''}${isTurn ? ' turn' : ''}${isWin ? ' win' : ''}${p.connected ? '' : ' away'}" style="left:${pos.x}%;top:${pos.y}%">
        ${avatar(i, p.name, p.avatar)}
        <div class="info"><div class="nm">${esc(p.name)}${g.dealer === i ? '<span class="dealer" title="Dealer">D</span>' : ''}${i === you ? '<span class="you">you</span>' : ''}</div>
        <div class="bw">${st}</div><div class="tot">Total <b>${p.score}</b></div></div>${lastHand}</div>`;
    }).join('');

    // trick cards
    const tcw = short ? 30 : narrow ? 40 : window.innerHeight < 700 ? 46 : 58;
    const handNo = players.reduce((a, p) => a + p.tricks, 0); // hands already finished this game
    const thisSweep = g.resolving ? `${g.round}:${handNo}` : null;
    const swept = g.resolving && sweepGo && sweepKey === thisSweep;
    const winPos = g.resolving ? seatPos((g.winner - you + n) % n, n) : null;
    const trick = g.trick.map((t, idx) => {
      const rel = (t.seat - you + n) % n;
      const pos = seatPos(rel, n);
      const x = 50 + pos.cos * (narrow ? 15 : short ? 12 : 17);
      const y = 44 + pos.sin * (narrow ? 12 : short ? 11 : 17);
      const isNew = idx === g.trick.length - 1 && !g.resolving;
      const [lx, ly] = swept ? [winPos.x, winPos.y] : [x, y];
      const tgt = winPos ? ` data-tx="${winPos.x}" data-ty="${winPos.y}"` : '';
      return `<div class="trick-card${g.resolving && g.winner === t.seat ? ' win' : ''}${isNew ? ' new' : ''}${swept ? ' sweep' : ''}"${tgt} style="left:${lx}%;top:${ly}%">${cardHTML(t.card, '', `--cw:${tcw}px`)}</div>`;
    }).join('');

    // status text
    let status = '';
    if (g.phase === 'bidding') status = g.turn === you ? 'Your bid' : `${esc(players[g.turn].name)} is bidding…`;
    else if (g.phase === 'playing') {
      if (g.resolving) status = `${g.winner === you ? 'You win' : esc(players[g.winner].name) + ' wins'} the hand`;
      else if (g.turn === you) status = g.trick.length ? 'Your turn' : 'Your lead';
      else status = `${esc(players[g.turn].name)} to play`;
    } else if (g.phase === 'roundEnd') status = 'Game complete';
    else if (g.phase === 'gameEnd') status = 'Final standings';
    const mine = (g.phase === 'bidding' || g.phase === 'playing') && g.turn === you && !g.resolving;

    // sounds: a chime when it is my turn to bid or to lead, once per turn; a fanfare at the final standings
    const myCall = mine && (g.phase === 'bidding' || g.trick.length === 0);
    if (myCall) {
      const k = `${g.round}:${g.phase}:${handNo}`;
      if (alertKey !== k) { alertKey = k; audio.chime(); }
    }
    if (g.phase === 'gameEnd') {
      if (endKey !== s.code) { endKey = s.code; audio.fanfare(); }
    } else endKey = null;
    audio.setWanted(g.phase !== 'gameEnd');

    // hand geometry
    const k = g.hand.length;
    const avail = Math.min(document.documentElement.clientWidth - 24, 960);
    const vh = window.innerHeight;
    const cw = short ? 40 : narrow ? (vh < 700 ? 50 : 58) : vh < 700 ? 56 : vh < 800 ? 66 : 80; // smaller cards on short screens so everything fits
    const step = k > 1 ? Math.min(cw * 0.95, (avail - cw) / (k - 1)) : 0;
    const handW = cw + step * Math.max(0, k - 1);
    const legal = new Set(g.legalPlays);
    const handCards = g.hand.map((c, i) => {
      const isLegal = legal.has(c);
      const cls = [isLegal ? 'legal' : '', g.phase === 'playing' && g.turn === you && !g.resolving && !isLegal ? 'dim' : '', selected === c ? 'sel' : ''].join(' ');
      return cardHTML(c, cls, `--cw:${cw}px;left:${i * step}px;z-index:${i + 1};${dealAnim ? `animation-delay:${i * 40}ms` : ''}`);
    }).join('');

    // bid panel
    let panel = '';
    if (g.phase === 'bidding' && g.turn === you) {
      const ok = new Set(g.legalBids);
      const banned = g.hook && g.players.filter((p) => p.bid !== null).length === n - 1 ? g.handSize - g.bidTotal : -1;
      const bk = `${g.round}:${g.handSize}`;
      if (bidKey !== bk) { bidKey = bk; bidVal = null; }
      if (bidVal === null || !ok.has(bidVal)) bidVal = nearestLegal(ok, bidVal === null ? 0 : bidVal, g.handSize);
      panel = `<div class="bidpanel"><div class="ttl">How many hands will you win? <span class="ttl-sub">${banned >= 0 && banned <= g.handSize ? `Hook rule: you can't bid ${banned}.` : `Bids so far total ${g.bidTotal}.`}</span></div>
        <div class="bidstep"><button class="btn bs" id="bidMinus" aria-label="Bid one less">−</button>
          <input id="bidIn" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" autocomplete="off" value="${bidVal}" aria-label="Your bid, 0 to ${g.handSize}">
          <button class="btn bs" id="bidPlus" aria-label="Bid one more">+</button>
          <button class="btn primary" id="bidGo">Bid</button></div></div>`;
    } else if (g.phase === 'playing' && g.turn === you && !g.resolving) {
      const hint = canHover ? 'Click a card to play it' : 'Tap a card to select, tap again to play';
      const led = g.trick.length ? `Follow ${SUIT_NAME[g.trick[0].card[1]]} if you can. ` : '';
      panel = `<div class="hand-hint">${led}${hint}</div>`;
    } else {
      panel = `<div class="hand-hint">&nbsp;</div>`;
    }

    const totalBid = g.phase !== 'bidding' ? g.bidTotal : null;
    const bidPill = totalBid !== null ? `<span class="pill ${totalBid === g.handSize ? 'ok' : totalBid > g.handSize ? 'bad' : ''}">Bids <b>${totalBid}</b> / ${g.handSize}</span>` : '';

    $app.innerHTML = `
      <div class="game">
        <div class="topbar">
          <div class="tb-left">
            <span class="pill">Game <b>${g.round}</b> / ${g.rounds}</span>
            <span class="pill">Cards <b>${g.handSize}</b></span>
            <span class="pill trump" role="img" aria-label="Trump suit: ${SUIT_NAME[g.trump]}" title="Trump: ${SUIT_NAME[g.trump]}"><span class="tlabel">Trump</span><span class="tsuit${trumpRed ? ' red' : ''}">${SUIT[g.trump]}</span></span>
            ${bidPill}
          </div>
          <div class="tb-center${mine ? ' mine' : ''}" role="status" aria-live="polite">${status || '&nbsp;'}</div>
          <div class="tb-right">${utilButtons({ settings: true })}${ibtn('scoreBtn', 'trophy', 'Scores')}${ibtn('quitBtn', 'leave', 'Leave game')}</div>
        </div>
        <div class="table-wrap"><div class="table">
          ${seats}${trick}
        </div></div>
        <div class="hand-area">
          <div class="panelslot">${panel}</div>
          <div class="hand${dealAnim ? ' deal' : ''}" style="width:${handW}px;height:${cw * 1.4 + 22}px">${handCards}</div>
        </div>
      </div>
      ${overlay(g, isHost)}`;
    dealAnim = false;

    // when a hand has been won, let everyone read it for a moment, then slide the cards to the winner
    if (thisSweep) {
      if (sweepKey !== thisSweep) {
        sweepKey = thisSweep;
        sweepGo = false;
        clearTimeout(sweepTimer);
        sweepTimer = setTimeout(() => {
          sweepGo = true;
          $app.querySelectorAll('.trick-card').forEach((el) => {
            el.classList.add('sweep');
            el.style.left = el.dataset.tx + '%';
            el.style.top = el.dataset.ty + '%';
          });
        }, SWEEP_DELAY);
      }
    } else {
      clearTimeout(sweepTimer);
      sweepKey = null;
      sweepGo = false;
    }

    placeLastHands();

    // events
    wireUtil();
    document.getElementById('scoreBtn').onclick = () => { showScores = true; render(); };
    document.getElementById('quitBtn').onclick = () => { if (confirm('Leave the game? A bot will play your hand while you are away, and you can rejoin with this browser.')) send({ type: 'leave' }); };
    const bidIn = document.getElementById('bidIn');
    if (bidIn) {
      const ok = new Set(g.legalBids);
      const hi = g.handSize;
      const paint = () => {
        bidIn.value = bidVal;
        document.getElementById('bidMinus').disabled = ![...ok].some((v) => v < bidVal);
        document.getElementById('bidPlus').disabled = ![...ok].some((v) => v > bidVal);
      };
      const stepBid = (d) => { for (let v = bidVal + d; v >= 0 && v <= hi; v += d) if (ok.has(v)) { bidVal = v; break; } paint(); };
      document.getElementById('bidMinus').onclick = () => stepBid(-1);
      document.getElementById('bidPlus').onclick = () => stepBid(1);
      bidIn.onfocus = () => bidIn.select();
      // typing: keep digits only, then snap to a legal bid (0 up to the cards you hold) when you leave the box
      bidIn.oninput = () => { bidIn.value = bidIn.value.replace(/\D/g, '').slice(0, 2); };
      bidIn.onchange = () => { const v = bidIn.value === '' ? bidVal : Number(bidIn.value); bidVal = nearestLegal(ok, Math.min(hi, v), hi); paint(); };
      bidIn.onkeydown = (e) => { if (e.key === 'Enter') { bidIn.onchange(); send({ type: 'bid', n: bidVal }); } else if (e.key === 'ArrowUp') { e.preventDefault(); stepBid(1); } else if (e.key === 'ArrowDown') { e.preventDefault(); stepBid(-1); } };
      document.getElementById('bidGo').onclick = () => { bidIn.onchange(); send({ type: 'bid', n: bidVal }); };
      paint();
    }
    $app.querySelectorAll('.hand .card.legal').forEach((el) => {
      el.onclick = () => {
        const c = el.dataset.card;
        if (canHover || selected === c) { selected = null; send({ type: 'play', card: c }); }
        else { selected = c; render(); }
      };
    });
    wireOverlay(g, isHost);
  }

  /* ------------------------------ overlays ------------------------------ */
  function scoreTable(g, upto) {
    const hist = g.history;
    const n = g.n;
    const rows = hist.map((h) => `<tr><td>G${h.round} · ${h.handSize}<span style="color:var(--mute)"> ${SUIT[h.trump]}</span></td>${h.points.map((p, i) => {
      const hit = p > 0;
      return `<td class="${hit ? 'hit' : 'miss'}" title="bid ${h.bids[i]}, won ${h.tricks[i]}">${hit ? '+' + p : '0'}<div style="font-size:.7rem;color:var(--mute);font-weight:400">${h.bids[i]}/${h.tricks[i]}</div></td>`;
    }).join('')}</tr>`).join('');
    return `<div class="scroll-x"><table class="grid"><thead><tr><th>Game</th>${g.players.map((p, i) => `<th${i === g.you ? ' style="color:var(--gold)"' : ''}>${esc(p.avatar || '')}<br>${esc(p.name)}</th>`).join('')}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${n + 1}" style="color:var(--mute)">No games finished yet</td></tr>`}</tbody>
      <tfoot><tr><td>Total</td>${g.players.map((p) => `<td>${p.score}</td>`).join('')}</tr></tfoot></table></div>
      <p class="sub" style="margin:8px 0 0">Small numbers show bid / hands won.</p>`;
  }

  function overlay(g, isHost) {
    if (g.phase === 'gameEnd') {
      const ranked = g.players.map((p, i) => ({ ...p, i })).sort((a, b) => b.score - a.score);
      const top = ranked[0].score;
      return `<div class="overlay"><div class="modal">
        <h2>Final standings</h2><p class="sub">${ranked.filter((r) => r.score === top).map((r) => esc(r.name)).join(' & ')} ${ranked.filter((r) => r.score === top).length > 1 ? 'tie for the win' : 'wins'} after ${g.rounds} game${g.rounds === 1 ? '' : 's'}.</p>
        ${ranked.map((r, idx) => `<div class="rank-row${r.score === top ? ' first' : ''}"><span class="pos">${idx + 1}</span>${avatar(r.i, r.name, r.avatar)}<span class="nm">${esc(r.name)}${r.i === g.you ? ' (you)' : ''}</span><span class="pts">${r.score}</span></div>`).join('')}
        <details style="margin-top:12px"><summary style="cursor:pointer;color:var(--mute)">Game by game</summary>${scoreTable(g)}</details>
        <div class="actions">${isHost ? '<button class="btn primary" id="againBtn">Back to lobby</button>' : '<span class="note">Waiting for the host…</span>'}<button class="btn" id="exitBtn">Leave</button></div>
      </div></div>`;
    }
    if (g.phase === 'roundEnd' && dismissedRoundEnd !== g.round) {
      const h = g.history[g.history.length - 1];
      return `<div class="overlay"><div class="modal">
        <h2>Game ${h.round} of ${g.rounds} complete</h2><p class="sub">${h.handSize} card${h.handSize > 1 ? 's' : ''} · trump ${SUIT[h.trump]} ${SUIT_NAME[h.trump]}</p>
        ${scoreTable(g)}
        <div class="actions"><span class="note" id="countdown"></span>
          <button class="btn" id="hideBtn">Hide</button>
          ${isHost ? '<button class="btn primary" id="contBtn">Next game</button>' : ''}</div>
      </div></div>`;
    }
    if (showScores) {
      return `<div class="overlay"><div class="modal"><h2>Scoreboard</h2><p class="sub">Win exactly your bid: 10 × bid (bid 0 = 10, bid 1 = 15). Otherwise 0.</p>${scoreTable(g)}
        <div class="actions"><button class="btn primary" id="closeScores">Close</button></div></div></div>`;
    }
    return '';
  }

  function wireOverlay(g, isHost) {
    const el = (id) => document.getElementById(id);
    if (el('closeScores')) el('closeScores').onclick = () => { showScores = false; render(); };
    if (el('againBtn')) el('againBtn').onclick = () => send({ type: 'again' });
    if (el('exitBtn')) el('exitBtn').onclick = () => send({ type: 'leave' });
    if (el('contBtn')) el('contBtn').onclick = () => send({ type: 'continue' });
    if (el('hideBtn')) el('hideBtn').onclick = () => { dismissedRoundEnd = g.round; render(); };
    if (el('countdown') && state.autoAt) {
      const upd = () => {
        const sec = Math.max(0, Math.ceil((state.autoAt - Date.now()) / 1000));
        const c = el('countdown');
        if (c) c.textContent = `Next game starts in ${sec}s`;
      };
      upd();
      countdownTimer = setInterval(upd, 500);
    }
  }

  /* ------------------------------ boot ------------------------------ */
  // The real visible height of the page (phone browsers resize it as the address bar shows and hides).
  // CSS reads it as --app-h, so the game screen always fits what is actually on screen.
  function setAppHeight() {
    document.documentElement.style.setProperty('--app-h', Math.round(window.innerHeight) + 'px');
  }
  setAppHeight();
  window.addEventListener('resize', setAppHeight);
  window.addEventListener('orientationchange', () => { setAppHeight(); setTimeout(setAppHeight, 300); });

  let resizeT;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => { if (screen === 'room' && state && state.started) render(); }, 150);
  });
  render();
  connect();
})();
