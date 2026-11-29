(() => {
  'use strict';

  if (window.top !== window) return;
  if (document.contentType && document.contentType !== 'text/html') return;
  if (window.__sabRunning) return;
  window.__sabRunning = true;

  /* ───────────── settings / tuning ───────────── */
  let SPEED = 1;      // 0.5 (slow) … 3 (fast), set from the popup
  let SOUND = true;
  const S = ms => ms / SPEED;

  const TICK = 26;                 // ms per "letter tick"
  const ERASE_LETTER_BUDGET = 4200; // ms of pure letter-eating per screen
  const BUILD_LETTER_BUDGET = 4200; // ms of pure typing per agent per screen
  const MAX_CHARS = 7000;          // max letters split into single glyphs
  const ERASE_OPS = 22;            // erase steps per screen
  const ERASE_SHELL_OPS = 6;
  const BUILD_OPS = 36;            // build steps per screen (spread over 9 agents)

  const COLORS = ['#00f0ff', '#ff2bd6', '#b6ff00', '#8b5cf6', '#ff8a00', '#3b82f6', '#00ffa3', '#ffe600', '#ff4d8d'];
  const ROLES = ['header', 'nav', 'hero', 'layout', 'content', 'media', 'cards', 'footer', 'polish'];
  const MAIN_COLOR = '#00f0ff';
  const ERASE_COLOR = '#ff3b6b';

  const SKIP = new Set(['script', 'style', 'noscript', 'link', 'meta', 'template', 'head', 'br', 'wbr', 'title']);
  const ATOMIC = new Set(['img', 'video', 'canvas', 'svg', 'iframe', 'input', 'select', 'textarea', 'button',
    'picture', 'object', 'embed', 'audio', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'hr']);

  const CP_FULL = 'inset(-40px -40px -40px -40px)';
  const CP_GONE = 'inset(-40px -40px -40px 100%)';
  const CP_GONE_R = 'inset(-40px 100% -40px -40px)';

  const ABORT = Symbol('abort');
  const state = { aborted: false, done: false };

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async ms => { await sleep(S(ms)); if (state.aborted) throw ABORT; };
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const cx = v => clamp(v, 6, innerWidth - 110);
  const cy = v => clamp(v, 6, innerHeight - 34);

  /* ───────────── tiny DOM helpers (no innerHTML: Trusted Types safe) ───────────── */
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v);
    }
    kids.flat().forEach(k => el.append(k));
    return el;
  }
  function s(tag, props = {}, ...kids) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
    kids.forEach(k => el.append(k));
    return el;
  }

  /* ───────────── sound (pure WebAudio synth, no files) ───────────── */
  const sfx = (() => {
    let ctx = null, master = null, noiseBuf = null, lastTick = 0;
    const note = i => 261.63 * Math.pow(2, [0, 2, 4, 7, 9, 12, 14, 16, 19][i % 9] / 12);

    const ensure = () => {
      if (!SOUND) return null;
      try {
        if (!ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return null;
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = 0.5;
          const comp = ctx.createDynamicsCompressor();
          master.connect(comp);
          comp.connect(ctx.destination);
          noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.5), ctx.sampleRate);
          const d = noiseBuf.getChannelData(0);
          for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        if (ctx.state === 'suspended') ctx.resume().catch(() => { });
        return ctx.state === 'running' ? ctx : null;
      } catch (e) { return null; }
    };

    const tone = (f, dur, o = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + (o.at || 0);
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(f, t);
      if (o.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.slide), t + dur);
      const v = o.gain != null ? o.gain : 0.08;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + (o.attack || 0.005));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + dur + 0.03);
    };

    const noise = (dur, o = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + (o.at || 0);
      const src = c.createBufferSource();
      src.buffer = noiseBuf;
      const f = c.createBiquadFilter();
      f.type = o.type || 'bandpass';
      f.Q.value = o.q || 1;
      f.frequency.setValueAtTime(o.f0 || 1000, t);
      if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + dur);
      const g = c.createGain();
      const v = o.gain != null ? o.gain : 0.06;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + Math.min(0.03, dur / 3));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(master);
      src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.03);
    };

    const limited = () => {
      const n = performance.now();
      if (n - lastTick < 22) return false;
      lastTick = n; return true;
    };

    return {
      unlock: ensure,
      tick(f = 1600) { if (limited()) tone(f * (0.92 + Math.random() * 0.16), 0.03, { type: 'square', gain: 0.014 }); },
      tickA(i) { if (limited()) tone(note(i) * 4 * (0.97 + Math.random() * 0.06), 0.045, { type: 'triangle', gain: 0.02 }); },
      type() { if (limited()) tone(2300 + Math.random() * 500, 0.02, { type: 'square', gain: 0.008 }); },
      erase() { noise(0.24, { f0: 3200, f1: 350, q: 0.9, gain: 0.07 }); tone(170, 0.18, { slide: 70, gain: 0.07 }); },
      select() { tone(880, 0.07, { type: 'triangle', gain: 0.045 }); tone(1320, 0.09, { type: 'triangle', gain: 0.035, at: 0.05 }); },
      thud() { tone(130, 0.24, { slide: 55, gain: 0.12 }); noise(0.14, { type: 'lowpass', f0: 900, f1: 200, gain: 0.05 }); },
      whoosh(d = 0.9) { noise(d, { f0: 250, f1: 2400, q: 1.2, gain: 0.07 }); },
      whooshDown(d = 0.7) { noise(d, { f0: 2400, f1: 300, q: 1.2, gain: 0.06 }); },
      chime() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.5, { gain: 0.06, at: i * 0.08 })); },
      sparkle() { for (let i = 0; i < 6; i++) tone(1400 + Math.random() * 2200, 0.16, { type: 'triangle', gain: 0.03, at: i * 0.05 + Math.random() * 0.03 }); },
      power() {
        tone(120, 0.55, { type: 'sawtooth', slide: 900, gain: 0.045 });
        noise(0.55, { f0: 300, f1: 3500, q: 1.5, gain: 0.05 });
        [392, 523.25, 659.25].forEach((f, i) => tone(f, 0.45, { gain: 0.05, at: 0.5 + i * 0.03 }));
      },
      spawn(i) { noise(0.5, { f0: 400, f1: 3000, q: 1.4, gain: 0.035 }); tone(note(i) * 2, 0.3, { slide: note(i) * 3, gain: 0.05 }); },
      pop(i) { tone(note(i) * 2, 0.14, { slide: note(i) * 2.7, gain: 0.05 }); },
      done() { [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => tone(f, 0.6, { gain: 0.06, at: i * 0.09 })); this.sparkle(); },
      cancel() { tone(440, 0.3, { type: 'sawtooth', slide: 200, gain: 0.05 }); tone(330, 0.35, { type: 'sawtooth', slide: 150, gain: 0.05, at: 0.18 }); }
    };
  })();

  /* ───────────── overlay styles ───────────── */
  const CSS = `
:host{all:initial}
*,*::before,*::after{box-sizing:border-box}
.root{position:fixed;inset:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.shield{position:fixed;inset:0;pointer-events:auto;cursor:default}
.grid,.dim{position:fixed;inset:0;pointer-events:none;opacity:0;transition:opacity .8s ease}
.grid{background-image:radial-gradient(circle,rgba(0,240,255,.24) 1px,transparent 1.4px);background-size:24px 24px}
.dim{background:radial-gradient(ellipse at 50% 40%,rgba(30,16,70,.35),rgba(5,6,16,.74));backdrop-filter:blur(3px)}
.layer{position:fixed;inset:0;pointer-events:none}

.cur{position:fixed;left:0;top:0;opacity:0;will-change:transform;pointer-events:none;
  filter:drop-shadow(0 0 3px var(--c)) drop-shadow(0 0 9px var(--c))}
.cur svg{display:block;overflow:visible}
.cur .tag{position:absolute;left:13px;top:15px;padding:1px 7px 2px;border-radius:7px;background:var(--c);color:#05060f;
  font:700 10px/14px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.2px;white-space:nowrap}

.frame{position:fixed;left:0;top:0;opacity:0;pointer-events:none;border:1.5px solid var(--c);border-radius:4px;
  background:color-mix(in srgb,var(--c) 9%,transparent);
  box-shadow:0 0 14px color-mix(in srgb,var(--c) 55%,transparent),inset 0 0 18px color-mix(in srgb,var(--c) 14%,transparent);
  transition:opacity .16s ease}
.frame .h{position:absolute;width:6px;height:6px;background:#fff;border:1.5px solid var(--c);border-radius:1px}
.h.tl{left:-4px;top:-4px}.h.tr{right:-4px;top:-4px}.h.bl{left:-4px;bottom:-4px}.h.br{right:-4px;bottom:-4px}

.ui{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none}

.pbtn{pointer-events:auto;position:relative;appearance:none;border:0;cursor:pointer;display:inline-flex;align-items:center;gap:10px;
  padding:15px 32px;border-radius:999px;font:700 16px/1 Inter,system-ui,sans-serif;color:#07081a;
  background:linear-gradient(135deg,#00f0ff,#8b5cf6 55%,#ff2bd6);
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.35),0 12px 44px rgba(139,92,246,.55),0 0 34px rgba(0,240,255,.4);
  animation:pop .55s cubic-bezier(.2,.9,.2,1.15) both;transition:transform .18s ease,box-shadow .2s ease}
.pbtn:hover{transform:scale(1.05);box-shadow:inset 0 0 0 1px rgba(255,255,255,.5),0 14px 54px rgba(139,92,246,.7),0 0 48px rgba(0,240,255,.6)}
.pbtn:active{transform:scale(.97)}
.pbtn::after{content:"";position:absolute;inset:-7px;border-radius:inherit;border:1.5px solid rgba(0,240,255,.65);animation:ring 1.9s ease-out infinite;pointer-events:none}
.pbtn .spark{font-size:18px}
.pbtn.out{animation:popout .25s ease forwards;pointer-events:none}

.card{pointer-events:auto;width:min(540px,calc(100vw - 32px));padding:22px 22px 20px;border-radius:22px;color:#eaf0ff;
  background:linear-gradient(180deg,rgba(24,26,52,.84),rgba(12,13,30,.88));border:1px solid rgba(255,255,255,.12);
  box-shadow:0 40px 100px rgba(0,0,0,.55),0 0 0 1px rgba(0,240,255,.08),0 0 70px rgba(139,92,246,.28);
  backdrop-filter:blur(22px) saturate(1.5);animation:cardin .5s cubic-bezier(.2,.9,.2,1) both}
.card.out{animation:cardout .22s ease forwards;pointer-events:none}
.head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
.title{font:700 12px/1 Inter,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#9fb0ff}
.dots{display:flex;gap:5px}
.dots i{width:7px;height:7px;border-radius:50%;background:var(--c);box-shadow:0 0 8px var(--c);animation:blink 1.4s ease-in-out infinite}
.prompt{padding:16px 16px 18px;border-radius:14px;background:rgba(3,4,14,.62);border:1px solid rgba(255,255,255,.08);
  font:500 15px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#f3f6ff;min-height:96px}
.prompt .lab{display:block;font:700 10px/1 Inter,system-ui,sans-serif;letter-spacing:.16em;color:#6f7bb8;margin-bottom:10px}
.caret{display:inline-block;width:8px;height:1.1em;background:#00f0ff;margin-left:2px;vertical-align:-2px;animation:caret 1s steps(1) infinite;box-shadow:0 0 10px #00f0ff}
.meta{margin:12px 2px 0;font:500 12px/1.4 Inter,system-ui,sans-serif;color:#7f8bc4}
.row{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
.btn{appearance:none;cursor:pointer;border-radius:12px;padding:13px 26px;font:700 14px/1 Inter,system-ui,sans-serif;
  transition:transform .15s,box-shadow .2s,background .2s,border-color .2s,color .2s}
.btn:hover{transform:translateY(-1px)}
.btn:active{transform:translateY(0) scale(.98)}
.btn.ghost{background:rgba(255,255,255,.04);color:#cfd6ff;border:1px solid rgba(255,255,255,.14)}
.btn.ghost:hover{background:rgba(255,59,107,.12);border-color:rgba(255,59,107,.55);color:#ffd6df}
.btn.primary{border:0;color:#07081a;background:linear-gradient(135deg,#00f0ff,#8b5cf6 60%,#ff2bd6);
  box-shadow:0 8px 30px rgba(139,92,246,.45),0 0 24px rgba(0,240,255,.3)}
.btn.primary:hover{box-shadow:0 10px 40px rgba(139,92,246,.65),0 0 34px rgba(0,240,255,.5)}
.btn:focus-visible,.pbtn:focus-visible{outline:2px solid #00f0ff;outline-offset:3px}

.toast{position:fixed;left:50%;bottom:32px;transform:translateX(-50%);padding:11px 20px;border-radius:999px;
  background:rgba(10,12,28,.88);border:1px solid rgba(0,240,255,.35);color:#dffcff;pointer-events:none;
  font:600 13px/1 Inter,system-ui,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.4),0 0 30px rgba(0,240,255,.25);
  animation:toastin .45s cubic-bezier(.2,.9,.2,1) both}
.toast.out{animation:toastout .35s ease forwards}

@keyframes pop{from{opacity:0;transform:scale(.6);filter:blur(8px)}to{opacity:1;transform:none;filter:blur(0)}}
@keyframes popout{to{opacity:0;transform:scale(.8);filter:blur(6px)}}
@keyframes ring{0%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(1.28)}}
@keyframes cardin{from{opacity:0;transform:translateY(18px) scale(.94);filter:blur(10px)}to{opacity:1;transform:none;filter:blur(0)}}
@keyframes cardout{to{opacity:0;transform:translateY(8px) scale(.96);filter:blur(8px)}}
@keyframes blink{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.15)}}
@keyframes caret{0%,49%{opacity:1}50%,100%{opacity:0}}
@keyframes toastin{from{opacity:0;transform:translate(-50%,16px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes toastout{to{opacity:0;transform:translate(-50%,10px)}}
`;

  /* ───────────── animation bookkeeping ───────────── */
  const hidden = new Map();   // el -> hide Animation
  const live = new Set();     // reveal Animations
  const opMap = new Map();    // el -> original opacity
  const wrapped = [];         // text nodes that were split into letters

  function hide(el, dur = 260, simple = false) {
    const prev = hidden.get(el);
    if (prev) prev.cancel();
    const kf = simple
      ? [{ opacity: opMap.get(el) != null ? opMap.get(el) : 1 }, { opacity: 0 }]
      : [{ clipPath: CP_FULL }, { opacity: 0, clipPath: CP_GONE }];
    const a = el.animate(kf, { duration: S(dur), easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' });
    hidden.set(el, a);
  }

  function reveal(el, dur = 520, simple = false) {
    const hid = hidden.get(el);
    const op = opMap.get(el) != null ? opMap.get(el) : 1;
    const kf = simple
      ? [{ opacity: 0 }, { opacity: op }]
      : [
        { opacity: 0, clipPath: CP_GONE_R, filter: 'blur(8px) brightness(1.8) saturate(1.5)' },
        { opacity: op, clipPath: CP_FULL, filter: 'blur(0px) brightness(1) saturate(1)' }
      ];
    const a = el.animate(kf, { duration: S(dur), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' });
    live.add(a);
    a.finished.then(() => {
      try { if (hid) hid.cancel(); a.cancel(); } catch (e) { /* noop */ }
      hidden.delete(el);
      live.delete(a);
    }).catch(() => { });
  }

  const letterOff = sp => { sp.style.transition = 'opacity .14s ease, filter .14s ease'; sp.style.opacity = '0'; sp.style.filter = 'blur(2px)'; };
  const letterOn = sp => { sp.style.transition = 'opacity .16s ease, filter .16s ease'; sp.style.opacity = '1'; sp.style.filter = 'blur(0px)'; };

  /* ───────────── text → single letters (reversible) ───────────── */
  const SEG = (typeof Intl !== 'undefined' && Intl.Segmenter) ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const NO_SHAPE = /[\u0590-\u08FF\u0900-\u0DFF\u0E00-\u109F\u1780-\u18AF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

  function wrapBlockText(el, limit) {
    const spans = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (p.closest('svg,script,style,textarea,select,noscript,canvas')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const str = n.nodeValue;
      if (str.length > 4000 || NO_SHAPE.test(str)) continue;
      if (spans.length + str.length > limit) break;
      const frag = document.createDocumentFragment();
      const pieces = [];
      let ws = '';
      const flush = () => {
        if (!ws) return;
        const tn = document.createTextNode(ws);
        frag.append(tn); pieces.push(tn); ws = '';
      };
      const gs = SEG ? Array.from(SEG.segment(str), x => x.segment) : Array.from(str);
      for (const g of gs) {
        if (/^\s+$/.test(g)) { ws += g; continue; }
        flush();
        const sp = document.createElement('sab-c');
        sp.textContent = g;
        frag.append(sp); pieces.push(sp); spans.push(sp);
      }
      flush();
      n.parentNode.insertBefore(frag, n);
      wrapped.push({ node: n, orig: str, pieces });
      n.nodeValue = '';
    }
    return spans;
  }

  function restoreText() {
    for (const w of wrapped) {
      try { w.pieces.forEach(p => p.remove()); w.node.nodeValue = w.orig; } catch (e) { /* noop */ }
    }
    wrapped.length = 0;
  }

  /* ───────────── collect page structure ───────────── */
  function hasVisual(cs) {
    if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return true;
    if (cs.backgroundImage !== 'none') return true;
    if (cs.boxShadow && cs.boxShadow !== 'none') return true;
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (parseFloat(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none') return true;
    }
    return false;
  }

  function hasPseudo(el) {
    for (const ps of ['::before', '::after']) {
      let p;
      try { p = getComputedStyle(el, ps); } catch (e) { continue; }
      const c = p.content;
      if (!c || c === 'none' || c === 'normal' || p.display === 'none') continue;
      if (c !== '""' && c !== "''") return true;
      if (hasVisual(p)) return true;
    }
    return false;
  }

  function collect() {
    const blocks = [];
    const shells = [];
    let seen = 0;
    const vh = innerHeight;

    const walk = (el, depth) => {
      if (seen++ > 20000 || blocks.length >= 2500) return;
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag) || el.id === '__sab_host__') return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') return;
      if (cs.display === 'contents') { for (const k of el.children) walk(k, depth); return; }
      if (cs.visibility === 'hidden' || cs.opacity === '0') return;

      const r = el.getBoundingClientRect();
      const kids = el.children;
      let hasText = false;
      for (const n of el.childNodes) {
        if (n.nodeType === 3 && n.nodeValue.trim()) { hasText = true; break; }
      }
      const atomic = ATOMIC.has(tag);
      const leaf = atomic || hasText || kids.length === 0;
      const near = r.top < vh * 3.3;

      if (leaf) {
        const big = hasText ? (r.width >= 1.5 && r.height >= 4) : (r.width >= 4 && r.height >= 4);
        if (!big) return;
        if (!atomic && !hasText && !hasVisual(cs) && !(near && hasPseudo(el))) return;
        opMap.set(el, parseFloat(cs.opacity) || 1);
        blocks.push({ el, left: r.left, docTop: r.top + window.scrollY, w: r.width, h: r.height, chars: null });
        return;
      }

      if (r.width >= 4 && r.height >= 4 && shells.length < 700) {
        if (hasVisual(cs) || (cs.display === 'list-item' && cs.listStyleType !== 'none') || (near && hasPseudo(el))) {
          opMap.set(el, parseFloat(cs.opacity) || 1);
          shells.push({ el, left: r.left, docTop: r.top + window.scrollY, w: r.width, h: r.height, depth });
        }
      }
      for (const k of kids) walk(k, depth + 1);
    };

    for (const k of document.body.children) walk(k, 0);
    return { blocks, shells };
  }

  const readingOrder = (a, b) => (Math.round(a.docTop / 24) - Math.round(b.docTop / 24)) || (a.left - b.left);
  const rectOf = el => el.getBoundingClientRect();
  const isChars = b => b.chars && b.chars.length > 0;

  function chunk(arr, cap) {
    const size = Math.max(1, Math.ceil(arr.length / cap));
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  function distribute(ops, n) {
    const w = ops.map(op => 12 + op.reduce((sum, b) => sum + (isChars(b) ? b.chars.length * 0.25 : 3), 0));
    const total = w.reduce((a, b) => a + b, 0) || 1;
    const out = Array.from({ length: n }, () => []);
    let acc = 0;
    ops.forEach((op, i) => {
      const mid = acc + w[i] / 2;
      out[Math.min(n - 1, Math.floor(mid / total * n))].push(op);
      acc += w[i];
    });
    return out;
  }

  function pointFor(r) {
    return {
      x: cx(r.left + clamp(r.width * 0.22, 8, 44)),
      y: cy(r.top + clamp(r.height * 0.3, 8, 26))
    };
  }
  function padRect(r) {
    const W = innerWidth, H = innerHeight;
    const l = clamp(r.left - 2, 0, W - 4), t = clamp(r.top - 2, 0, H - 4);
    const rr = clamp(r.right + 2, 4, W), bb = clamp(r.bottom + 2, 4, H);
    return { left: Math.round(l), top: Math.round(t), width: Math.max(4, Math.round(rr - l)), height: Math.max(4, Math.round(bb - t)) };
  }
  function splitVisible(spans) {
    const vis = [], off = [];
    for (const sp of spans) {
      const r = sp.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) vis.push(sp); else off.push(sp);
    }
    return { vis, off };
  }

  function scrollToY(y, ms = 900) {
    const startY = window.scrollY;
    const dist = y - startY;
    if (Math.abs(dist) < 2) return Promise.resolve();
    const dur = S(ms);
    return new Promise(res => {
      const t0 = performance.now();
      const ease = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
      const fallback = setTimeout(res, dur + 400);
      const step = now => {
        if (state.aborted) { clearTimeout(fallback); res(); return; }
        const k = Math.min(1, (now - t0) / dur);
        window.scrollTo({ top: startY + dist * ease(k), behavior: 'instant' });
        if (k < 1) requestAnimationFrame(step);
        else { clearTimeout(fallback); res(); }
      };
      requestAnimationFrame(step);
    });
  }

  /* ───────────── overlay classes ───────────── */
  class Cursor {
    constructor(parent, { color, label, size = 18 }) {
      this.el = h('div', { class: 'cur' });
      this.el.style.setProperty('--c', color);
      this.el.append(s('svg', { viewBox: '0 0 16 22', width: size, height: Math.round(size * 22 / 16) },
        s('path', {
          d: 'M1.5 1.5 L1.5 17 L5.6 13.3 L8.4 19.6 L11 18.5 L8.2 12.3 L13.8 12.3 Z',
          fill: color, stroke: '#ffffff', 'stroke-opacity': '.9', 'stroke-width': '1', 'stroke-linejoin': 'round'
        })));
      if (label) this.el.append(h('span', { class: 'tag', text: label }));
      parent.append(this.el);
    }
    place(x, y) {
      this.el.style.transition = 'transform 0s, opacity .6s ease';
      this.el.style.transform = `translate3d(${x}px,${y}px,0)`;
      void this.el.offsetWidth;
    }
    moveTo(x, y, ms = 400) {
      this.el.style.transition = `transform ${S(ms)}ms cubic-bezier(.22,.8,.2,1), opacity .6s ease`;
      this.el.style.transform = `translate3d(${x}px,${y}px,0)`;
    }
    show() { this.el.style.opacity = '1'; }
    hide() { this.el.style.opacity = '0'; }
  }

  class Frame {
    constructor(parent, color) {
      this.el = h('div', { class: 'frame' });
      this.el.style.setProperty('--c', color);
      ['tl', 'tr', 'bl', 'br'].forEach(c => this.el.append(h('i', { class: 'h ' + c })));
      parent.append(this.el);
    }
    show(r) {
      const e = this.el.style;
      e.transform = `translate3d(${r.left}px,${r.top}px,0)`;
      e.width = r.width + 'px';
      e.height = r.height + 'px';
      e.opacity = '1';
    }
    hide() { this.el.style.opacity = '0'; }
  }

  /* ───────────── lifecycle ───────────── */
  let host = null;
  let shieldEl = null;
  const lockBlock = e => { e.preventDefault(); };
  const lockKeys = e => {
    if (e.key === 'Escape') { cleanup(); return; }
    sfx.unlock();
    if ([' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) e.preventDefault();
  };
  let locked = false;
  function lock() {
    if (locked) return; locked = true;
    window.addEventListener('wheel', lockBlock, { passive: false, capture: true });
    window.addEventListener('touchmove', lockBlock, { passive: false, capture: true });
    window.addEventListener('keydown', lockKeys, true);
  }
  function unlock() {
    if (!locked) return; locked = false;
    window.removeEventListener('wheel', lockBlock, true);
    window.removeEventListener('touchmove', lockBlock, true);
    window.removeEventListener('keydown', lockKeys, true);
  }
  function cleanup() {
    if (state.done) return;
    state.done = true;
    state.aborted = true;
    unlock();
    live.forEach(a => { try { a.cancel(); } catch (e) { /* noop */ } });
    hidden.forEach(a => { try { a.cancel(); } catch (e) { /* noop */ } });
    live.clear(); hidden.clear();
    restoreText();
    if (host) host.remove();
    window.__sabRunning = false;
  }

  function goGoogle() {
    const url = 'https://www.google.com/';
    try {
      chrome.storage.local.set({ skipHost: 'www.google.com', skipUntil: Date.now() + 8000 }, () => { location.href = url; });
    } catch (e) { location.href = url; }
    setTimeout(() => { location.href = url; }, 900);
  }

  /* ───────────── main sequence ───────────── */
  async function run() {
    if (window.scrollY > 4) window.scrollTo({ top: 0, behavior: 'instant' });
    const { blocks, shells } = collect();

    /* split the page into up to 3 screens */
    const vh = innerHeight, vw = innerWidth;
    const pageH = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const maxY = Math.max(0, pageH - vh);
    const ys = [];
    for (let k = 0; k < 3; k++) {
      const y = Math.min(Math.round(k * vh * 0.9), maxY);
      if (!ys.length || y > ys[ys.length - 1] + 40) ys.push(y);
      if (y >= maxY) break;
    }
    const hits = (o, i) => o.docTop < ys[i] + vh && o.docTop + o.h > ys[i] && o.left < vw && o.left + o.w > 0;

    const screens = ys.map(() => []);
    const rest = [];
    for (const b of blocks) {
      let k = -1;
      for (let i = 0; i < ys.length; i++) { if (hits(b, i)) { k = i; break; } }
      if (k < 0) rest.push(b); else screens[k].push(b);
    }
    screens.forEach(a => a.sort(readingOrder));
    if (screens.reduce((n, a) => n + a.length, 0) < 2) { window.__sabRunning = false; return; }

    const shellFirst = ys.map(() => []);
    const shellLast = ys.map(() => []);
    const restShells = [];
    for (const sh of shells) {
      let f = -1, l = -1;
      for (let i = 0; i < ys.length; i++) { if (hits(sh, i)) { if (f < 0) f = i; l = i; } }
      if (f < 0) restShells.push(sh); else { shellFirst[f].push(sh); shellLast[l].push(sh); }
    }
    shellFirst.forEach(a => a.sort((x, y) => x.depth - y.depth));
    shellLast.forEach(a => a.sort((x, y) => y.depth - x.depth));

    /* split text into single letters (limited, reversible) */
    let charsLeft = MAX_CHARS;
    for (const arr of screens) {
      for (const b of arr) {
        if (charsLeft <= 0) break;
        const sp = wrapBlockText(b.el, charsLeft);
        if (sp.length) { b.chars = sp; charsLeft -= sp.length; }
      }
    }

    /* mount overlay */
    host = document.createElement('div');
    host.id = '__sab_host__';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const st = document.createElement('style');
      st.textContent = CSS;
      shadow.append(st);
    }
    const root = h('div', { class: 'root' });
    const grid = h('div', { class: 'grid' });
    const dim = h('div', { class: 'dim' });
    const shield = h('div', { class: 'shield' });
    shieldEl = shield;
    shield.addEventListener('pointerdown', () => sfx.unlock());
    const layer = h('div', { class: 'layer' });
    const ui = h('div', { class: 'ui' });
    root.append(grid, dim, shield, layer, ui);
    shadow.append(root);
    document.documentElement.append(host);
    lock();

    const W = () => innerWidth;
    const H = () => innerHeight;

    try {
      /* ═════════ 1. ERASE ═════════ */
      const mainCur = new Cursor(layer, { color: MAIN_COLOR, size: 16 });
      const eraseFrame = new Frame(layer, ERASE_COLOR);

      mainCur.place(W() * 0.5, H() * 0.45);
      mainCur.show();
      sfx.spawn(0);
      grid.style.opacity = '1';
      await wait(800);

      rest.forEach(b => hide(b.el, 1));
      restShells.forEach(sh => hide(sh.el, 1, true));

      const eraseOp = async (op, c) => {
        let i = 0;
        while (i < op.length) {
          const b = op[i];
          if (isChars(b)) {
            const r = rectOf(b.el);
            const { vis, off } = splitVisible(b.chars);
            off.forEach(letterOff);
            eraseFrame.show(padRect(r));
            if (vis.length) {
              const rr = vis[0].getBoundingClientRect();
              mainCur.moveTo(cx(rr.left), cy(rr.top + rr.height * 0.6), 240);
              await wait(260);
            }
            sfx.select();
            for (let j = 0; j < vis.length; j += c) {
              const part = vis.slice(j, j + c);
              part.forEach(letterOff);
              const rr = part[part.length - 1].getBoundingClientRect();
              mainCur.moveTo(cx(rr.left + 1), cy(rr.top + rr.height * 0.6), TICK * 1.8);
              sfx.tick(1400 + (j % 7) * 90);
              await wait(TICK);
            }
            hide(b.el, 300);
            sfx.erase();
            await wait(170);
            i++;
          } else {
            const run = [];
            while (i < op.length && !isChars(op[i])) { run.push(op[i]); i++; }
            const r0 = rectOf(run[0].el);
            const pt = pointFor(r0);
            eraseFrame.show(padRect(r0));
            mainCur.moveTo(pt.x, pt.y, 230);
            await wait(250);
            sfx.erase();
            run.forEach((x, j) => setTimeout(() => { if (!state.aborted) hide(x.el, 320); }, S(j * 55)));
            await wait(Math.min(run.length * 55, 700) + 220);
          }
        }
        eraseFrame.hide();
        await wait(70);
      };

      const eraseShellOp = async op => {
        const r0 = rectOf(op[0].el);
        eraseFrame.show(padRect(r0));
        mainCur.moveTo(cx(r0.left + 8), cy(r0.top + 8), 260);
        await wait(280);
        sfx.erase();
        op.forEach((x, j) => setTimeout(() => { if (!state.aborted) hide(x.el, 420, true); }, S(j * 60)));
        await wait(Math.min(op.length * 60, 600) + 300);
        eraseFrame.hide();
        await wait(60);
      };

      for (let k = 0; k < ys.length; k++) {
        if (k > 0) {
          mainCur.moveTo(W() * 0.5, H() - 70, 380);
          await wait(400);
          sfx.whoosh(1.0);
          await scrollToY(ys[k], 1000);
          await wait(200);
        }
        const total = screens[k].reduce((n, b) => n + (isChars(b) ? b.chars.length : 0), 0);
        const c = clamp(Math.ceil(total * TICK / ERASE_LETTER_BUDGET), 1, 30);
        for (const op of chunk(screens[k], ERASE_OPS)) await eraseOp(op, c);
        for (const op of chunk(shellLast[k], ERASE_SHELL_OPS)) await eraseShellOp(op);
      }
      await wait(400);
      if (ys.length > 1) {
        mainCur.moveTo(W() * 0.5, 70, 500);
        sfx.whoosh(1.1);
        await scrollToY(0, 1100);
        await wait(150);
      }

      /* ═════════ 2. PROMPT ═════════ */
      const pbtn = h('button', { class: 'pbtn', type: 'button' },
        h('span', { class: 'spark', text: '✦' }), h('span', { text: 'Prompt' }));
      ui.append(pbtn);
      sfx.chime();
      mainCur.moveTo(W() / 2 + 46, H() / 2 + 6, 800);
      await new Promise(res => pbtn.addEventListener('click', res, { once: true }));
      if (state.aborted) throw ABORT;

      sfx.sparkle();
      pbtn.classList.add('out');
      mainCur.hide();
      dim.style.opacity = '1';
      await sleep(240);
      pbtn.remove();

      /* ═════════ 3. BUILD / CANCEL ═════════ */
      const typed = h('span', { class: 'typed' });
      const caret = h('span', { class: 'caret' });
      const dots = h('div', { class: 'dots' }, COLORS.map((c, i) => {
        const d = h('i'); d.style.setProperty('--c', c); d.style.animationDelay = (i * 90) + 'ms'; return d;
      }));
      const cancelBtn = h('button', { class: 'btn ghost', type: 'button', text: 'Cancel' });
      const buildBtn = h('button', { class: 'btn primary', type: 'button', text: 'Build' });
      const card = h('div', { class: 'card' },
        h('div', { class: 'head' }, h('div', { class: 'title', text: '✦ Sub-agents · ready' }), dots),
        h('div', { class: 'prompt' }, h('span', { class: 'lab', text: 'PROMPT' }), typed, caret),
        h('div', { class: 'meta', text: '9 agents · parallel · letter by letter · from zero' }),
        h('div', { class: 'row' }, cancelBtn, buildBtn));
      ui.append(card);

      const promptText = 'Rebuild ' + location.hostname + ' from scratch — block by block, letter by letter, with 9 parallel sub-agents.';
      (async () => {
        let n = 0;
        for (const ch of promptText) {
          if (state.aborted) return;
          typed.textContent += ch;
          if (n++ % 2 === 0) sfx.type();
          await sleep(rand(16, 34));
        }
      })();

      const choice = await new Promise(res => {
        cancelBtn.addEventListener('click', () => res('cancel'), { once: true });
        buildBtn.addEventListener('click', () => res('build'), { once: true });
      });
      if (state.aborted) throw ABORT;

      card.classList.add('out');
      if (choice === 'cancel') {
        sfx.cancel();
        await sleep(380);
        goGoogle();
        return;
      }
      sfx.power();
      await sleep(260);

      /* ═════════ 4. REBUILD ═════════ */
      const t0 = performance.now();
      card.remove();
      dim.style.opacity = '0';

      const w = W(), hh = H(), m = 44;
      const spawns = [
        [-m, -m], [w / 2, -m], [w + m, -m],
        [-m, hh / 2], [w / 2, hh / 2], [w + m, hh / 2],
        [-m, hh + m], [w / 2, hh + m], [w + m, hh + m]
      ];
      const agents = spawns.map((sp, i) => ({
        cur: new Cursor(layer, { color: COLORS[i], label: 'agent-' + (i + 1) + ' · ' + ROLES[i], size: 18 }),
        frame: new Frame(layer, COLORS[i]),
        spawn: sp
      }));

      agents.forEach((a, i) => {
        setTimeout(() => {
          if (state.aborted) return;
          a.cur.place(a.spawn[0], a.spawn[1]);
          a.cur.show();
          sfx.spawn(i);
          a.cur.moveTo(clamp(a.spawn[0], 24, w - 150), clamp(a.spawn[1], 24, hh - 44), 1100);
        }, S(i * 130));
      });
      await wait(9 * 130 + 1200);

      const buildOp = async (a, idx, op, c) => {
        a.frame.hide();
        const r0 = rectOf(op[0].el);
        const pt = pointFor(r0);
        a.cur.moveTo(pt.x, pt.y, rand(420, 560));
        await wait(rand(460, 600));
        a.frame.show(padRect(r0));
        sfx.select();
        await wait(rand(140, 220));
        let i = 0;
        while (i < op.length) {
          const b = op[i];
          if (isChars(b)) {
            const r = rectOf(b.el);
            a.frame.show(padRect(r));
            reveal(b.el, 360);
            sfx.pop(idx);
            const { vis, off } = splitVisible(b.chars);
            off.forEach(letterOn);
            if (vis.length) {
              const rr = vis[0].getBoundingClientRect();
              a.cur.moveTo(cx(rr.left), cy(rr.top + rr.height * 0.6), 240);
              await wait(260);
            }
            for (let j = 0; j < vis.length; j += c) {
              const part = vis.slice(j, j + c);
              part.forEach(letterOn);
              const rr = part[part.length - 1].getBoundingClientRect();
              a.cur.moveTo(cx(rr.right + 2), cy(rr.top + rr.height * 0.6), TICK * 1.8);
              sfx.tickA(idx);
              await wait(TICK);
            }
            await wait(140);
            i++;
          } else {
            const run = [];
            while (i < op.length && !isChars(op[i])) { run.push(op[i]); i++; }
            const r1 = rectOf(run[0].el);
            const p1 = pointFor(r1);
            a.frame.show(padRect(r1));
            a.cur.moveTo(p1.x, p1.y, 260);
            await wait(280);
            sfx.pop(idx);
            run.forEach((x, j) => setTimeout(() => { if (!state.aborted) reveal(x.el, 520); }, S(j * 70)));
            await wait(Math.min(run.length * 70, 800) + 300);
          }
        }
        a.frame.hide();
        await wait(rand(80, 160));
      };

      const buildShellOp = async (a, idx, op) => {
        a.frame.hide();
        const r0 = rectOf(op[0].el);
        a.cur.moveTo(cx(r0.left + 8), cy(r0.top + 8), rand(420, 540));
        await wait(rand(460, 580));
        a.frame.show(padRect(r0));
        sfx.thud();
        op.forEach((x, j) => setTimeout(() => { if (!state.aborted) reveal(x.el, 520, true); }, S(j * 70)));
        await wait(Math.min(op.length * 70, 700) + 460);
        a.frame.hide();
      };

      const wander = a => a.cur.moveTo(rand(w * 0.2, w * 0.7), rand(hh * 0.2, hh * 0.7), 1000);

      for (let k = 0; k < ys.length; k++) {
        if (k > 0) {
          agents.forEach(a => a.frame.hide());
          sfx.whoosh(1.0);
          await scrollToY(ys[k], 1000);
          await wait(250);
        }

        /* A: layout boxes first (borders, panels, backgrounds, bullets) */
        const shellUnits = chunk(shellFirst[k], 9);
        if (shellUnits.length) {
          await Promise.all(agents.map(async (a, i) => {
            await wait(rand(0, 250));
            if (shellUnits[i]) await buildShellOp(a, i, shellUnits[i]); else wander(a);
          }));
        }

        /* B: content, letter by letter */
        const ops = chunk(screens[k], BUILD_OPS);
        const queues = distribute(ops, 9);
        await Promise.all(agents.map(async (a, i) => {
          await wait(rand(0, 300));
          const q = queues[i];
          if (!q.length) { wander(a); return; }
          const total = q.reduce((n, op) => n + op.reduce((m2, b) => m2 + (isChars(b) ? b.chars.length : 0), 0), 0);
          const c = clamp(Math.ceil(total * TICK / BUILD_LETTER_BUDGET), 1, 30);
          for (const op of q) await buildOp(a, i, op, c);
        }));
      }

      rest.forEach(b => reveal(b.el, 400));
      restShells.forEach(sh => reveal(sh.el, 400, true));
      await wait(700);
      if (ys.length > 1) {
        sfx.whoosh(1.2);
        await scrollToY(0, 1200);
      }
      await wait(200);

      /* ═════════ 5. DONE ═════════ */
      sfx.whooshDown(0.9);
      agents.forEach((a, i) => {
        setTimeout(() => { a.cur.moveTo(a.spawn[0], a.spawn[1], 1000); a.cur.hide(); }, S(i * 80));
      });
      grid.style.opacity = '0';
      await wait(9 * 80 + 700);

      restoreText();
      shield.remove();
      unlock();
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      const toast = h('div', { class: 'toast', text: '✓ Built by 9 sub-agents · ' + secs + 's' });
      root.append(toast);
      sfx.done();
      await sleep(2600);
      toast.classList.add('out');
      await sleep(400);
      cleanup();
    } catch (e) {
      if (e !== ABORT) console.warn('[Sub-Agent Builder]', e);
      cleanup();
    }
  }

  /* ───────────── bootstrap ───────────── */
  function getSettings() {
    return new Promise(res => {
      try { chrome.storage.local.get(['enabled', 'skipHost', 'skipUntil', 'speed', 'sound'], v => res(v || {})); }
      catch (e) { res({}); }
    });
  }

  (async () => {
    const st = await getSettings();
    if (st.enabled === false) { window.__sabRunning = false; return; }
    if (st.skipUntil && st.skipUntil > Date.now() && st.skipHost === location.hostname) { window.__sabRunning = false; return; }
    if (typeof st.speed === 'number' && st.speed >= 0.25 && st.speed <= 4) SPEED = st.speed;
    SOUND = st.sound !== false;
    if (document.readyState !== 'complete') {
      await Promise.race([new Promise(r => window.addEventListener('load', r, { once: true })), sleep(6000)]);
    }
    await sleep(450);
    if (!document.body) { window.__sabRunning = false; return; }
    await run();
  })();
})();
