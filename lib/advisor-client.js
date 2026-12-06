// The browser side of the AI property advisor (POST /api/ai/advisor).
//
// Four jobs, none of which needs the page's state:
//   streamAdvisor   reads the reply as it is written, one event per line
//   renderReply     draws the reply's text into an element, safely
//   createVoice     speech to text, in Arabic or English (the browser's)
//   createListener  speech to text, Arabic and English at once
//   createSpeaker   reads a reply aloud, for the voice conversation
//   saveThread /    keeps the conversation for this browser tab
//   loadThread
//
// No key lives here. The browser sends text to our own route and gets text,
// cards and links back; it never talks to a model itself. The one third
// party it talks to directly is ElevenLabs' recogniser, with a single-use
// address our server hands out (createListener).

/* ── The stream ──────────────────────────────────────────────────────────
   application/x-ndjson: one JSON object per line. A line that will not parse
   is skipped rather than ending the reply; the server never sends one, so a
   bad line means a proxy mangled something, and the rest is still worth
   showing. */
// `body` and `headers` let another route reuse the reader with its own
// fields and the session token.
export async function streamAdvisor({ message, lang, transcript, voice, signal, onEvent, endpoint = '/api/ai/advisor', body, headers }) {
  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', ...(headers || {}) },
      credentials: 'same-origin',
      body: JSON.stringify(body || { message, lang, transcript: transcript || undefined, voice: voice ? true : undefined }),
      signal
    });
  } catch (e) {
    if (signal && signal.aborted) return { ended: 'stopped' };
    onEvent({ t: 'error', code: 'offline' });
    return { ended: 'error' };
  }

  if (!res.body) {
    onEvent({ t: 'error', code: res.ok ? 'unavailable' : statusCode(res.status) });
    return { ended: 'error' };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = null;
  const handle = line => {
    if (!line.trim()) return;
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (!ev || typeof ev.t !== 'string') return;
    if (ev.t === 'done') ended = 'done';
    if (ev.t === 'error') ended = 'error';
    onEvent(ev);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        handle(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    buffer += decoder.decode();
    handle(buffer);
  } catch (e) {
    if (signal && signal.aborted) return { ended: 'stopped' };
    if (!ended) onEvent({ t: 'error', code: 'interrupted' });
    return { ended: 'error' };
  }
  // A response that closed without saying how it ended was cut off on the way.
  if (!ended) {
    onEvent({ t: 'error', code: res.ok ? 'interrupted' : statusCode(res.status) });
    return { ended: 'error' };
  }
  return { ended };
}

function statusCode(status) {
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'not_configured';
  if (status === 413) return 'too_long';
  if (status === 400) return 'bad_request';
  if (status === 401) return 'sign_in';
  if (status === 403) return 'not_open';
  if (status === 404) return 'not_found';
  return 'unavailable';
}

/* ── Rendering a reply ───────────────────────────────────────────────────
   The model's text is Markdown-ish. It is drawn with createElement and text
   nodes only: never innerHTML, so nothing the model writes (or a web page it
   read persuades it to write) can become markup or script.

   Supported: paragraphs, line breaks, **bold**, *italic*, `code`, bullet and
   numbered lists, simple tables, and [label](url) links. A link is only a
   link when it points somewhere the reply has a reason to send people: this
   site, or a host in `hosts` (the reply's own sources and listings). Anything
   else stays plain text.

   Citations arrive as \ue000 1,2 \ue001 markers, put there by the page from
   the server's cite events; the server strips that range from model text, so
   no marker can be forged. */
const CITE = /\ue000([\d,]+)\ue001/g;

export function renderReply(el, text, { sources = [], hosts = [], citeLabel = 'Source' } = {}) {
  if (!el) return;
  const key = text + '\u0000' + sources.length + '\u0000' + hosts.join(',');
  if (el.__rendered === key) return;
  el.__rendered = key;
  while (el.firstChild) el.removeChild(el.firstChild);
  const allowed = new Set(['akarat.ai', ...hosts.map(h => String(h).replace(/^www\./, '').toLowerCase())]);
  const bySource = new Map(sources.map(s => [s.n, s]));
  const ctx = { allowed, bySource, citeLabel };
  for (const block of blocks(String(text || ''))) el.appendChild(renderBlock(block, ctx));
}

function blocks(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push({ type: 'p', lines: para }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { flush(); continue; }
    // A table: a header row, a |---| separator, then rows.
    if (/^\|.*\|$/.test(trimmed) && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
      flush();
      const rows = [cells(trimmed)];
      i += 2;
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) { rows.push(cells(lines[i].trim())); i++; }
      i--;
      out.push({ type: 'table', rows });
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const number = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line);
    if (bullet || number) {
      flush();
      const type = bullet ? 'ul' : 'ol';
      const last = out[out.length - 1];
      const item = bullet ? bullet[1] : number[2];
      if (last && last.type === type) last.items.push(item);
      else out.push({ type, items: [item], start: number ? Number(number[1]) : 1 });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(trimmed);
    if (heading) { flush(); out.push({ type: 'h', text: heading[1] }); continue; }
    para.push(line);
  }
  flush();
  return out;
}

const cells = row => row.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

function renderBlock(b, ctx) {
  if (b.type === 'p') {
    const p = document.createElement('p');
    p.setAttribute('dir', 'auto');
    b.lines.forEach((line, i) => {
      if (i) p.appendChild(document.createElement('br'));
      inline(p, line.trim(), ctx);
    });
    return p;
  }
  if (b.type === 'h') {
    const p = document.createElement('p');
    p.setAttribute('dir', 'auto');
    p.setAttribute('data-md', 'h');
    const strong = document.createElement('strong');
    inline(strong, b.text, ctx);
    p.appendChild(strong);
    return p;
  }
  if (b.type === 'ul' || b.type === 'ol') {
    const list = document.createElement(b.type);
    list.setAttribute('dir', 'auto');
    if (b.type === 'ol' && b.start > 1) list.setAttribute('start', String(b.start));
    for (const item of b.items) {
      const li = document.createElement('li');
      inline(li, item, ctx);
      list.appendChild(li);
    }
    return list;
  }
  // table
  const wrap = document.createElement('div');
  wrap.setAttribute('data-md', 'tablewrap');
  const table = document.createElement('table');
  table.setAttribute('dir', 'auto');
  b.rows.forEach((row, r) => {
    const tr = document.createElement('tr');
    for (const cell of row) {
      const td = document.createElement(r === 0 ? 'th' : 'td');
      inline(td, cell, ctx);
      tr.appendChild(td);
    }
    if (r === 0) {
      const thead = document.createElement('thead');
      thead.appendChild(tr);
      table.appendChild(thead);
    } else {
      let tbody = table.querySelector('tbody');
      if (!tbody) { tbody = document.createElement('tbody'); table.appendChild(tbody); }
      tbody.appendChild(tr);
    }
  });
  wrap.appendChild(table);
  return wrap;
}

// Inline spans, left to right. Each pattern is tried at the earliest position
// it matches; text between matches is plain text.
const INLINE = [
  { re: /\ue000([\d,]+)\ue001/y, kind: 'cite' },
  { re: /\*\*([^*\n]+?)\*\*/y, kind: 'strong' },
  { re: /__([^_\n]+?)__/y, kind: 'strong' },
  { re: /\*([^*\s][^*\n]*?)\*/y, kind: 'em' },
  { re: /`([^`\n]+)`/y, kind: 'code' },
  { re: /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)/y, kind: 'link' }
];
const STARTS = /[\ue000*_`[]/g;

function inline(parent, text, ctx) {
  let i = 0;
  let plain = '';
  const flushPlain = () => { if (plain) { parent.appendChild(document.createTextNode(plain)); plain = ''; } };
  while (i < text.length) {
    STARTS.lastIndex = i;
    const m = STARTS.exec(text);
    if (!m) { plain += text.slice(i); break; }
    plain += text.slice(i, m.index);
    i = m.index;
    let matched = false;
    for (const { re, kind } of INLINE) {
      re.lastIndex = i;
      const hit = re.exec(text);
      if (!hit) continue;
      // Read the end before span() recurses: the nested pass reuses these
      // same regex objects and moves their lastIndex.
      const end = re.lastIndex;
      flushPlain();
      parent.appendChild(span(kind, hit, ctx));
      i = end;
      matched = true;
      break;
    }
    if (!matched) { plain += text[i]; i += 1; }
  }
  flushPlain();
}

function span(kind, hit, ctx) {
  if (kind === 'cite') {
    const sup = document.createElement('sup');
    sup.setAttribute('data-md', 'cite');
    hit[1].split(',').map(Number).filter(Boolean).forEach(n => {
      const s = ctx.bySource.get(n);
      // A source without a web address (the reader's own document) is a
      // badge, not a link; its title carries the passage cited.
      const linkable = !!(s && /^https?:\/\//i.test(s.url || ''));
      const a = document.createElement(linkable ? 'a' : 'span');
      a.textContent = String(n);
      if (s) {
        if (linkable) {
          a.setAttribute('href', s.url);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener noreferrer nofollow');
        }
        a.setAttribute('title', `${ctx.citeLabel} ${n}: ${s.title}${s.quote ? ` — “${String(s.quote).slice(0, 240)}”` : ''}`);
      }
      sup.appendChild(a);
    });
    return sup;
  }
  if (kind === 'link') {
    const [, label, href] = hit;
    let host = '';
    try { host = new URL(href).hostname.replace(/^www\./, '').toLowerCase(); } catch { /* not a URL */ }
    const ok = host && [...ctx.allowed].some(h => host === h || host.endsWith('.' + h));
    if (!ok) return document.createTextNode(label);
    const a = document.createElement('a');
    a.textContent = label;
    a.setAttribute('href', href);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer nofollow');
    return a;
  }
  const el = document.createElement(kind);
  if (kind === 'code') el.textContent = hit[1];
  else inline(el, hit[1], ctx);
  return el;
}

/* ── Voice ───────────────────────────────────────────────────────────────
   Dictation the way people expect it: tap the microphone, say the whole
   thing, and the text arrives in the box at once, when they pause or tap
   Done. Nothing is typed into the box word by word while they speak.

   The browser's own speech recognition (Chrome, Edge, Safari, Samsung
   Internet): no audio reaches our server. Recognition happens in the
   browser's speech service, which for Chrome is Google's and for Safari is
   Apple's. Jordanian Arabic is asked for first; a browser that has no
   Jordanian model falls back to Saudi, then generic Arabic.

   Browsers differ: desktop Chrome keeps listening through pauses, Android
   Chrome and Safari often end on their own after one, and Android can
   repeat earlier words in later results. So the transcript is rebuilt from
   every result each time, a result that repeats the text before it replaces
   it, and a session that ends early is restarted while the person is still
   speaking. A pause of SILENCE_MS after speech finishes the dictation.

   Firefox and most in-app browsers have no recognition, and createVoice
   returns null there: the page hides the microphone rather than offering
   one that cannot work. */
const VOICE_LANGS = { ar: ['ar-JO', 'ar-SA', 'ar'], en: ['en-US', 'en-GB', 'en'] };
const SILENCE_MS = 2600;
const NO_SPEECH_MS = 9000;
const MAX_MS = 120_000;

export function voiceSupported() {
  return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition)
    && (window.isSecureContext !== false);
}

// Two stretches of speech as one text. A later stretch that repeats the
// earlier one (Android sends the whole utterance again) replaces it.
export function joinSpeech(a, b) {
  const x = (a || '').trim();
  const y = (b || '').trim();
  if (!x) return y;
  if (!y) return x;
  const lx = x.toLocaleLowerCase();
  const ly = y.toLocaleLowerCase();
  if (ly.startsWith(lx)) return y;
  if (lx.endsWith(ly)) return x;
  return `${x} ${y}`;
}

/* ── Cutting in while the advisor talks ──────────────────────────────────
   The microphone stays open while a reply is read aloud, so the person can
   talk over it as with a person. It also hears the reply coming out of the
   speakers; what a recogniser makes of that echo is the reply's own words
   (give or take a letter) and its numbers said aloud. A transcript is the
   person's only from where it stops matching the reply: two words in a row
   the reply does not contain, or one word meaning "stop". The app runs the
   same rules (mobile/lib/features/ai_search/voice/barge_in.dart). */

const normWord = w => String(w || '')
  .toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/ؤ/g, 'و')
  .replace(/ئ/g, 'ي')
  .replace(/[^\p{L}\p{N}]/gu, '');

const wordsOf = text => String(text || '').split(/\s+/).filter(w => normWord(w));

function wordForms(w) {
  const n = normWord(w);
  if (!n) return [];
  const out = new Set([n]);
  for (const p of ['وال', 'بال', 'فال', 'كال', 'لل', 'ال', 'و', 'ب', 'ل', 'ف']) {
    if (n.startsWith(p) && n.length - p.length >= 2) out.add(n.slice(p.length));
  }
  if (n.length > 3 && n.endsWith('s')) out.add(n.slice(0, -1));
  return [...out];
}

function withinOne(a, b) {
  if (a === b) return true;
  if (a.length === b.length) {
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++diff > 1) return false;
    return true;
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0, j = 0, skipped = false;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) { i++; j++; } else { if (skipped) return false; skipped = true; j++; }
  }
  return true;
}

// Numbers and money as a voice reads them aloud.
const SPOKEN = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty',
  'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'million', 'and', 'point',
  'dinar', 'dinars', 'jod', 'jd', 'percent', 'square', 'metres', 'meters', 'sqm', 'per', 'month', 'night',
  'صفر', 'واحد', 'وحده', 'اثنين', 'ثنتين', 'اثنتين', 'ثلاث', 'ثلاثه', 'تلات', 'تلاته', 'اربع', 'اربعه', 'خمس',
  'خمسه', 'ست', 'سته', 'سبع', 'سبعه', 'ثمان', 'ثماني', 'ثمانيه', 'تمن', 'تمنيه', 'تسع', 'تسعه', 'عشر', 'عشره',
  'احدعش', 'اطنعش', 'عشرين', 'ثلاثين', 'تلاتين', 'اربعين', 'خمسين', 'ستين', 'سبعين', 'ثمانين', 'تمانين',
  'تسعين', 'ميه', 'مئه', 'مية', 'ميتين', 'مئتين', 'مائه', 'الف', 'الاف', 'الفين', 'مليون', 'ملايين', 'فاصله',
  'دينار', 'دنانير', 'بالميه', 'بالمئه', 'متر', 'مربع', 'شهريا', 'بالشهر', 'لليله', 'بالليله'
].map(normWord));

const STOP_WORDS = new Set([
  'stop', 'wait', 'hold', 'hang', 'sorry', 'pause', 'enough', 'excuse', 'no', 'nope',
  'لا', 'بس', 'وقف', 'وقفي', 'اوقف', 'اوقفي', 'استني', 'استنى', 'استنا', 'لحظة', 'خلص', 'خلاص', 'اسكت', 'اسكتي', 'بكفي'
].map(normWord));

// Someone following along ("mm-hm", "yeah", "اه", "تمام"): not cutting in.
const BACKCHANNEL = new Set([
  'mm', 'mhm', 'mmhm', 'hmm', 'uh', 'um', 'huh', 'uhhuh', 'aha', 'ah', 'oh', 'ok', 'okay', 'yeah', 'yes', 'yep',
  'right', 'sure', 'cool', 'nice', 'great', 'wow',
  'اه', 'اها', 'ااه', 'ايوه', 'ايوا', 'اي', 'اكيد', 'تمام', 'ماشي', 'طيب', 'حلو', 'زاكي', 'ممم', 'امم', 'يب', 'نعم'
].map(normWord));

/** take(heard): the person's words in the transcript so far, or null while
 *  all of it could be the reply heard back. Once found, the cut stays put.
 *  add(more): more of the reply, written after listening began.
 *  stirring: the last transcript had a word that is not the reply's, not yet
 *  enough to cut in (the voice is turned down meanwhile). */
export function createEchoFilter(reply) {
  const said = new Set(wordsOf(reply).flatMap(wordForms));
  let cut = null;
  let stirring = false;
  const isEcho = w => {
    const forms = wordForms(w);
    if (!forms.length) return true;
    if (forms.some(f => said.has(f) || SPOKEN.has(f) || /^[\d.,٫٬%]+$/.test(f))) return true;
    const n = forms[0];
    if (n.length < 4) return false;
    for (const r of said) if (r.length >= 4 && Math.abs(r.length - n.length) <= 1 && withinOne(n, r)) return true;
    return false;
  };
  const ignored = w => isEcho(w) || BACKCHANNEL.has(normWord(w));
  const start = words => {
    for (let i = 0; i < words.length; i++) {
      if (ignored(words[i])) continue;
      if (STOP_WORDS.has(normWord(words[i]))) return i;
      if (i + 1 < words.length && !ignored(words[i + 1])) return i;
    }
    return null;
  };
  return {
    take(heard) {
      const words = wordsOf(heard);
      if (cut === null) cut = start(words);
      stirring = cut === null && words.some(w => !ignored(w));
      return cut === null ? null : words.slice(cut).join(' ');
    },
    add(more) {
      for (const f of wordsOf(more).flatMap(wordForms)) said.add(f);
    },
    get interrupted() { return cut !== null; },
    get stirring() { return stirring; }
  };
}

// Words a sentence does not end on.
const UNFINISHED = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'because', 'with', 'without', 'in', 'on', 'at', 'to', 'for', 'of',
  'from', 'near', 'by', 'about', 'than', 'that', 'which', 'like', 'um', 'uh', 'er', 'hmm', 'my', 'some', 'under',
  'over', 'around', 'between', 'is', 'are', 'i', 'want', 'need', 'maybe', 'also', 'if',
  'و', 'او', 'بس', 'يعني', 'في', 'فيه', 'من', 'على', 'عن', 'مع', 'ب', 'ل', 'الى', 'لل', 'عشان', 'لانه', 'اللي',
  'انه', 'بدي', 'بدنا', 'كمان', 'اذا', 'لو', 'ام', 'امم', 'اه', 'هاي', 'هاد', 'هذا', 'هذه', 'تبع', 'جنب', 'قريب',
  'حوالي', 'اقل', 'اكثر', 'تحت', 'فوق', 'بين'
].map(normWord));

/** How long a pause ends the person's turn after `heard`, in ms: about a
 *  second, longer when they stopped on a word with more to come ("in",
 *  "و", "يعني") or have said only a word or two. The app does the same
 *  (endOfTurnPause in mobile/lib/features/ai_search/voice/barge_in.dart). */
export function endOfTurnPause(heard) {
  const words = wordsOf(heard);
  if (!words.length) return 1800;
  if (UNFINISHED.has(normWord(words[words.length - 1]))) return 1900;
  if (words.length <= 2) return 1500;
  return 1000;
}

/**
 * One dictation at a time. onState reports 'listening', 'hearing' (speech
 * is coming in), 'finishing' and 'idle'; onFinal gets the whole transcript
 * once; onError gets a code when nothing usable was heard.
 *   start(lang)    begin listening ('ar' or 'en')
 *   done()         finish now and deliver what was heard
 *   cancel()       stop and discard
 *   setLang(lang)  carry on in the other language, keeping what was heard
 */
export function createVoice({ onFinal, onError, onState, onBarge, onStir, silenceMs = SILENCE_MS, noSpeechMs = NO_SPEECH_MS }) {
  // silenceMs: 'turn' ends a turn the way people do (endOfTurnPause).
  const pauseAfter = text => (silenceMs === 'turn' ? endOfTurnPause(text) : silenceMs);
  if (!voiceSupported()) return null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  let tries = [];
  let kept = '';        // from earlier sessions of this dictation
  let finals = '';      // this session's finished results
  let interim = '';     // this session's words still being recognised
  let active = false;
  let finishing = false;
  let startedAt = 0;
  let lastHeard = 0;
  let restarts = 0;
  let state = 'idle';
  let tick = null;
  let endWait = null;
  // Listening through a reply (start(lang, { echo })): nothing counts until
  // the person cuts in, and then only their words do.
  let echo = null;

  const say = st => { if (st !== state) { state = st; onState && onState(st); } };
  const raw = () => joinSpeech(kept, joinSpeech(finals, interim));
  const waiting = () => !!echo && !echo.interrupted;
  const heard = () => (echo ? echo.take(raw()) || '' : raw());
  const clear = () => {
    clearInterval(tick); tick = null;
    clearTimeout(endWait); endWait = null;
  };
  const quiet = r => {
    if (!r) return;
    r.onstart = r.onresult = r.onerror = r.onend = r.onspeechstart = null;
  };

  const deliver = () => {
    if (!active) return;
    const text = heard();
    clear();
    quiet(rec);
    active = false;
    finishing = false;
    say('idle');
    if (text) onFinal && onFinal(text);
    else onError && onError('no-speech');
  };

  const fail = code => {
    // What was said before a failure is still the person's: keep it.
    if (heard()) { deliver(); return; }
    clear();
    quiet(rec);
    try { rec && rec.abort(); } catch { /* not running */ }
    active = false;
    finishing = false;
    say('idle');
    onError && onError(code);
  };

  const begin = () => {
    finals = '';
    interim = '';
    const r = new SR();
    rec = r;
    r.lang = tries[0];
    r.interimResults = true;
    r.continuous = true;
    r.maxAlternatives = 1;
    r.onstart = () => { if (rec === r) say('listening'); };
    r.onspeechstart = () => { if (rec === r && !waiting()) { lastHeard = Date.now(); say('hearing'); } };
    r.onresult = e => {
      if (rec !== r) return;
      // Rebuilt from every result, not appended: browsers revise earlier ones.
      let f = '';
      let t = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const words = res && res[0] ? String(res[0].transcript || '') : '';
        if (res.isFinal) f = joinSpeech(f, words);
        else t = `${t} ${words}`.trim();
      }
      finals = f;
      interim = t;
      if (waiting()) {
        if (!heard()) {
          // A word that is not the reply's: perhaps the person starting.
          if (echo.stirring && onStir) onStir();
          return;
        }
        // Cut in: from here it is an ordinary turn.
        restarts = 0;
        startedAt = Date.now();
        onBarge && onBarge(heard());
      }
      lastHeard = Date.now();
      if (!finishing) say('hearing');
    };
    r.onerror = e => {
      if (rec !== r) return;
      const code = e && e.error;
      // No model for this dialect: try the next one quietly.
      if ((code === 'language-not-supported' || code === 'bad-grammar') && tries.length > 1) {
        tries = tries.slice(1);
        quiet(r);
        try { r.abort(); } catch { /* already stopped */ }
        kept = joinSpeech(kept, joinSpeech(finals, interim));
        begin();
        return;
      }
      if (code === 'aborted' || code === 'no-speech') return; // onend decides
      // Could not listen through the reply: it is simply read to the end.
      if (waiting()) { api.cancel(); return; }
      fail(code === 'service-not-allowed' ? 'not-allowed' : code || 'other');
    };
    r.onend = () => {
      if (rec !== r) return;
      kept = joinSpeech(kept, joinSpeech(finals, interim));
      finals = '';
      interim = '';
      if (finishing) { deliver(); return; }
      // Still listening through the reply: carry on while it is read.
      if (waiting()) {
        if (restarts < 60) { restarts += 1; begin(); } else api.cancel();
        return;
      }
      const since = Date.now() - startedAt;
      // Ended by itself after the person spoke and paused: that is the end.
      if (kept && Date.now() - lastHeard >= pauseAfter(heard()) - 400) { deliver(); return; }
      // Ended early (a browser that stops at every pause, or a hiccup):
      // listen again while there is reason to.
      if (restarts < 8 && since < MAX_MS && (kept || since < noSpeechMs)) {
        restarts += 1;
        begin();
        return;
      }
      if (kept) deliver();
      else fail('no-speech');
    };
    try {
      r.start();
    } catch {
      fail('busy');
    }
  };

  const api = {
    start(lang, { echo: filter = null } = {}) {
      if (active) return;
      echo = filter;
      tries = (VOICE_LANGS[lang] || VOICE_LANGS.en).slice();
      kept = '';
      finals = '';
      interim = '';
      active = true;
      finishing = false;
      restarts = 0;
      startedAt = Date.now();
      lastHeard = 0;
      state = 'idle';
      if (!echo) say('listening');
      begin();
      tick = setInterval(() => {
        if (!active || finishing || waiting()) return;
        const now = Date.now();
        if (heard() && lastHeard && now - lastHeard > pauseAfter(heard())) api.done();
        else if (!heard() && now - startedAt > noSpeechMs) fail('no-speech');
        else if (now - startedAt > MAX_MS) api.done();
        else if (state === 'hearing' && now - lastHeard > 900) say('listening');
      }, 200);
    },
    done() {
      if (!active || finishing) return;
      finishing = true;
      say('finishing');
      try { rec && rec.stop(); } catch { /* not running */ }
      // A recogniser that never reports its end still delivers.
      endWait = setTimeout(deliver, 1500);
    },
    cancel() {
      if (!active) return;
      clear();
      quiet(rec);
      try { rec && rec.abort(); } catch { /* not running */ }
      active = false;
      finishing = false;
      kept = finals = interim = '';
      echo = null;
      say('idle');
    },
    setLang(lang) {
      if (!active || finishing) return;
      quiet(rec);
      try { rec && rec.abort(); } catch { /* not running */ }
      kept = raw();
      tries = (VOICE_LANGS[lang] || VOICE_LANGS.en).slice();
      begin();
    },
    // Earlier names, kept for callers that use them.
    stop() { api.done(); },
    abort() { api.cancel(); },
    get listening() { return active; },
    get startedAt() { return startedAt; }
  };
  return api;
}

/* ── Listening in Arabic and English at once ─────────────────────────────
   A browser's recognition hears one language at a time, so the person had
   to say which they would speak. ElevenLabs' realtime recogniser hears
   Jordanian Arabic and English together, mixed in one sentence if need be:
   the microphone is streamed to it (16-bit PCM at 16 kHz) over a WebSocket
   whose single-use address /api/ai/listen hands out, so the key stays on
   the server. The browser's echo cancellation keeps most of the advisor's
   own voice out of the microphone; the echo filter does the rest.

   createListener has createVoice's API and chooses between the two: the
   bilingual recogniser when the site has one, else the browser's own (and
   the page shows its language switch). onMode('cloud' | 'device') says
   which, once known. One session serves a whole conversation, from the
   first start() to close(); between turns the recogniser is sent silence,
   so nothing said then counts for the next turn. */

const LISTEN_ENDPOINT = '/api/ai/listen';
// A session that ends sooner than this after opening is not replaced:
// something is wrong that another would only repeat.
const SHORTEST_SESSION_MS = 5000;

export function listenSupported() {
  return typeof window !== 'undefined' && typeof WebSocket === 'function'
    && !!(window.AudioContext || window.webkitAudioContext)
    && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
    && window.isSecureContext !== false;
}

/** A streaming linear resampler: Float32 chunks at `from` Hz in, samples at
 *  `to` Hz out. */
export function createResampler(from, to) {
  const step = from / to;
  let pos = 0;
  let last = 0;
  return input => {
    const out = [];
    if (!input.length) return out;
    // pos is measured from input[0]; -1 < pos < 0 falls between the last
    // sample of the chunk before and input[0].
    while (pos <= input.length - 1) {
      const i = Math.floor(pos);
      const f = pos - i;
      const a = i < 0 ? last : input[i];
      const b = i + 1 < input.length ? input[i + 1] : a;
      out.push(a + (b - a) * f);
      pos += step;
    }
    pos -= input.length;
    last = input[input.length - 1];
    return out;
  };
}

/** Samples in -1..1 as 16-bit little-endian PCM, base64. */
export function pcm16Base64(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Whether `heard` stops on a word no sentence ends on ("and", "يعني"). */
export function endsMidThought(heard) {
  const words = wordsOf(heard);
  return words.length > 0 && UNFINISHED.has(normWord(words[words.length - 1]));
}

/**
 * The bilingual recogniser, with createVoice's API (start, done, cancel,
 * listening) plus open() and close(). open() resolves to 'ok',
 * 'not-allowed', 'audio-capture' or 'unavailable' (no session to be had).
 * deps: { fetch, WebSocket, getUserMedia, AudioContext, holdMs } for tests.
 */
export function createCloudVoice({
  onFinal, onError, onState, onBarge, onStir, silenceMs = SILENCE_MS, noSpeechMs = NO_SPEECH_MS,
  endpoint = LISTEN_ENDPOINT, holdMs = 900, deps = {}
}) {
  const doFetch = deps.fetch || ((...a) => fetch(...a));
  const WS = deps.WebSocket || (typeof WebSocket === 'function' ? WebSocket : null);
  const getMic = deps.getUserMedia || (c => navigator.mediaDevices.getUserMedia(c));
  const Ctx = deps.AudioContext || (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext));
  const pauseAfter = text => (silenceMs === 'turn' ? endOfTurnPause(text) : silenceMs);

  let ctx = null, stream = null, source = null, proc = null, resample = null;
  let ws = null, opening = null, openedAt = 0, refused = false, closedGen = 0;
  let rate = 16000;
  let pending = [];      // resampled samples not yet sent
  let early = [];        // chunks captured before the socket opened
  let committed = '', interim = '';
  let skip = false;      // the sentence under way when start() was called
  let active = false, finishing = false;
  let startedAt = 0, lastHeard = 0;
  let state = 'idle';
  let tick = null, hold = null;
  let echo = null;

  const say = st => { if (st !== state) { state = st; onState && onState(st); } };
  const raw = () => joinSpeech(committed, interim);
  const waiting = () => !!echo && !echo.interrupted;
  const heard = () => (echo ? echo.take(raw()) || '' : raw());
  const clear = () => {
    clearInterval(tick); tick = null;
    clearTimeout(hold); hold = null;
  };

  const deliver = () => {
    if (!active) return;
    const text = heard();
    clear();
    active = false;
    finishing = false;
    committed = '';
    echo = null;
    say('idle');
    if (text) onFinal && onFinal(text);
    else onError && onError('no-speech');
  };

  const fail = code => {
    if (heard()) { deliver(); return; }
    clear();
    active = false;
    finishing = false;
    committed = '';
    echo = null;
    say('idle');
    onError && onError(code);
  };

  // A sentence the recogniser has finished: the end of the turn, unless it
  // stopped on "and" or "يعني", which waits a little for more.
  const sentenceDone = () => {
    clearTimeout(hold);
    if (finishing || !endsMidThought(heard())) { deliver(); return; }
    hold = setTimeout(deliver, holdMs);
  };

  const onMessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    const type = m && m.message_type;
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    if (type === 'partial_transcript') {
      interim = text;
      if (skip || !active || !text) return;
      clearTimeout(hold);
      if (waiting()) {
        if (!heard()) { if (echo.stirring && onStir) onStir(); return; }
        startedAt = Date.now();
        onBarge && onBarge(heard());
      }
      lastHeard = Date.now();
      if (!finishing) say('hearing');
    } else if (type === 'committed_transcript') {
      interim = '';
      if (skip) { skip = false; return; }
      if (!active || !text) return;
      committed = joinSpeech(committed, text);
      if (waiting()) {
        if (!heard()) { if (echo.stirring && onStir) onStir(); return; }
        startedAt = Date.now();
        onBarge && onBarge(heard());
      }
      lastHeard = Date.now();
      sentenceDone();
    } else if (type === 'auth_error' || type === 'quota_exceeded' || type === 'unaccepted_terms') {
      refused = true;
      try { ws && ws.close(); } catch { /* closing */ }
    } else if (typeof type === 'string' && (/error$|exceeded$/.test(type) || type === 'rate_limited')) {
      try { ws && ws.close(); } catch { /* closing */ }
    }
  };

  const send = samples => {
    // Between turns the recogniser hears silence, not the room.
    const audio = active ? samples : new Array(samples.length).fill(0);
    const msg = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm16Base64(audio), commit: false, sample_rate: rate });
    if (ws && ws.readyState === 1) ws.send(msg);
    else if (active && early.length < 60) early.push(msg); // up to 3 s
  };

  const onAudio = input => {
    if (!resample) return;
    for (const s of resample(input)) pending.push(s);
    const chunk = rate / 20; // 50 ms
    while (pending.length >= chunk) send(pending.splice(0, chunk));
  };

  // The microphone, through Web Audio, resampled to the recogniser's rate.
  const startMic = async () => {
    if (stream) return 'ok';
    try {
      stream = await getMic({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      const name = e && e.name;
      return name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'audio-capture' : 'unavailable';
    }
    if (!ctx && Ctx) ctx = new Ctx();
    if (!ctx) return 'unavailable';
    try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* resumes on the next tap */ }
    source = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(2048, 1, 1);
    resample = createResampler(ctx.sampleRate, rate);
    proc.onaudioprocess = e => onAudio(e.inputBuffer.getChannelData(0));
    source.connect(proc);
    // Nothing is written to the output: it is connected only so it runs.
    proc.connect(ctx.destination);
    return 'ok';
  };

  const mint = async () => {
    try {
      const r = await doFetch(endpoint, { method: 'POST', credentials: 'same-origin' });
      if (!r.ok) return null;
      const s = await r.json();
      if (!s || typeof s.url !== 'string' || !/^wss:\/\//.test(s.url)) return null;
      return s;
    } catch {
      return null;
    }
  };

  const connect = url => new Promise(resolve => {
    let socket;
    try { socket = new WS(url); } catch { resolve(null); return; }
    const timer = setTimeout(() => { try { socket.close(); } catch { /* closing */ } resolve(null); }, 8000);
    socket.onopen = () => { clearTimeout(timer); resolve(socket); };
    socket.onerror = () => { clearTimeout(timer); resolve(null); };
  });

  const ended = socket => {
    if (socket !== ws) return;
    ws = null;
    interim = '';
    const brief = Date.now() - openedAt < SHORTEST_SESSION_MS;
    const again = !refused && !brief ? api.open() : Promise.resolve('unavailable');
    again.then(r => { if (r !== 'ok' && active) fail('network'); });
  };

  const openSession = async () => {
    const gen = closedGen;
    if (refused || !WS) return 'unavailable';
    const [session, mic] = await Promise.all([mint(), startMic()]);
    if (gen !== closedGen) return 'unavailable';
    if (mic !== 'ok') return mic;
    if (!session) return 'unavailable';
    const socket = await connect(session.url);
    if (!socket) return 'unavailable';
    if (gen !== closedGen) { try { socket.close(); } catch { /* closing */ } return 'unavailable'; }
    rate = session.sampleRate || 16000;
    if (ctx) resample = createResampler(ctx.sampleRate, rate);
    ws = socket;
    openedAt = Date.now();
    socket.onmessage = onMessage;
    socket.onclose = () => ended(socket);
    socket.onerror = () => { try { socket.close(); } catch { /* closing */ } };
    for (const m of early) socket.send(m);
    early = [];
    return 'ok';
  };

  const api = {
    bilingual: true,
    /** Gets the microphone and a session ready; call inside a tap the first
     *  time, so the browser lets audio start. */
    open() {
      if (ws && ws.readyState === 1) return Promise.resolve('ok');
      // Inside the tap: a context made later starts suspended.
      if (!ctx && Ctx) { try { ctx = new Ctx(); } catch { ctx = null; } }
      return opening || (opening = openSession().finally(() => { opening = null; }));
    },
    start(lang, { echo: filter = null } = {}) {
      if (active) return;
      echo = filter;
      committed = '';
      skip = !!interim;
      interim = '';
      early = [];
      active = true;
      finishing = false;
      startedAt = Date.now();
      lastHeard = 0;
      state = 'idle';
      if (!echo) say('listening');
      // The recogniser ends a sentence itself, about a second after the
      // person stops; this is the fallback for one that never does.
      tick = setInterval(() => {
        if (!active || finishing || waiting()) return;
        const now = Date.now();
        if (heard() && lastHeard && now - lastHeard > pauseAfter(heard()) + 1600) api.done();
        else if (!heard() && now - startedAt > noSpeechMs) fail('no-speech');
        else if (now - startedAt > MAX_MS) api.done();
        else if (state === 'hearing' && now - lastHeard > 1500) say('listening');
      }, 200);
    },
    done() {
      if (!active || finishing) return;
      finishing = true;
      say('finishing');
      // The sentence under way is committed within a moment of silence.
      clearTimeout(hold);
      hold = setTimeout(deliver, 700);
    },
    cancel() {
      if (!active) return;
      clear();
      active = false;
      finishing = false;
      committed = '';
      echo = null;
      say('idle');
    },
    setLang() { /* both at once: nothing to change */ },
    close() {
      api.cancel();
      closedGen += 1;
      const socket = ws;
      ws = null;
      if (socket) { socket.onclose = null; try { socket.close(); } catch { /* closing */ } }
      try { proc && proc.disconnect(); source && source.disconnect(); } catch { /* gone */ }
      if (stream) stream.getTracks().forEach(t => t.stop());
      try { ctx && ctx.close(); } catch { /* closed */ }
      ctx = stream = source = proc = resample = null;
      pending = [];
      early = [];
      interim = '';
    },
    stop() { api.done(); },
    abort() { api.cancel(); },
    get listening() { return active; },
    get startedAt() { return startedAt; }
  };
  return api;
}

/**
 * createVoice's API, listening in both languages when the site can, else
 * in the browser's own recognition. Null when neither is possible.
 *   onMode('cloud' | 'device')   which is in use, once known
 *   bilingual                    true while the bilingual recogniser is
 *   close()                      the conversation is over: let go of the
 *                                microphone and the session
 */
export function createListener(opts) {
  const { onMode, onError } = opts;
  const cloud = listenSupported() ? createCloudVoice(opts) : null;
  if (!cloud && !voiceSupported()) return null;
  let mode = cloud ? null : 'device';
  let device = null;
  const useDevice = () => {
    if (!device) device = createVoice(opts);
    mode = 'device';
    onMode && onMode(mode);
    return device;
  };
  if (!cloud) useDevice();
  const current = () => (mode === 'device' ? device : cloud);
  const api = {
    start(lang, o) {
      if (mode === 'device') { if (device) device.start(lang, o); else onError && onError('unsupported'); return; }
      cloud.start(lang, o);
      cloud.open().then(r => {
        if (r === 'ok') {
          if (mode !== 'cloud') { mode = 'cloud'; onMode && onMode(mode); }
          return;
        }
        const was = cloud.listening;
        cloud.cancel();
        if (r === 'not-allowed' || r === 'audio-capture') { if (was) onError && onError(r); return; }
        // No bilingual recogniser to be had: the browser's own, if it has one.
        cloud.close();
        const d = voiceSupported() ? useDevice() : null;
        if (!d) { if (was) onError && onError('unsupported'); return; }
        if (was) d.start(lang, o);
      });
    },
    done() { const c = current(); if (c) c.done(); },
    cancel() { const c = current(); if (c) c.cancel(); },
    setLang(lang) { const c = current(); if (c) c.setLang(lang); },
    close() {
      const c = current();
      if (c) c.cancel();
      if (cloud) cloud.close();
      // The next conversation tries the bilingual recogniser again.
      if (cloud && mode === 'device') mode = null;
    },
    stop() { api.done(); },
    abort() { api.cancel(); },
    get bilingual() { return mode === 'cloud'; },
    get mode() { return mode; },
    get listening() { const c = current(); return !!(c && c.listening); },
    get startedAt() { const c = current(); return c ? c.startedAt : 0; }
  };
  return api;
}

/* ── Speaking a reply ────────────────────────────────────────────────────
   The voice conversation reads the advisor's answer aloud with the
   browser's own speech synthesis: nothing is sent anywhere, and the voice
   is whichever one the device has for that language. A device with no
   Arabic voice cannot read Arabic; speak() then reports 'no-voice' and the
   page shows the reply as text instead. */

// The share of a text's letters that are Arabic.
export function arabicShare(text) {
  const letters = String(text || '').match(/\p{L}/gu) || [];
  if (!letters.length) return 0;
  return letters.filter(c => /\p{Script=Arabic}/u.test(c)).length / letters.length;
}

/** A reply as it should be said: no markup, citations, table rows or links. */
export function speakable(text, max = 900) {
  const out = String(text || '')
    .replace(/\ue000[^\ue001]*\ue001/g, '')
    .split('\n')
    .filter(line => !/^\s*\|.*\|\s*$/.test(line) && !/^\s*[-:| ]{3,}\s*$/.test(line))
    .map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^#+\s*/, ''))
    .join('\n')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (out.length <= max) return out;
  // Stop at the end of a sentence rather than mid-word.
  const cut = out.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('؟ '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'), cut.lastIndexOf('! '));
  return (end > max * 0.5 ? cut.slice(0, end + 1) : cut).trim();
}

/** Sentences, so a long reply is queued in pieces (Chrome cuts a long one off). */
export function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?؟…])\s+|\n+/u)
    .map(s => s.trim())
    .filter(Boolean);
}

export function speechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
}

const SPEAK_LANGS = { ar: ['ar-JO', 'ar-SA', 'ar-EG', 'ar'], en: ['en-US', 'en-GB', 'en'] };

function pickVoice(voices, lang) {
  for (const want of SPEAK_LANGS[lang]) {
    const exact = voices.find(v => String(v.lang).replace('_', '-').toLowerCase() === want.toLowerCase());
    if (exact) return exact;
  }
  return voices.find(v => String(v.lang).toLowerCase().startsWith(lang)) || null;
}

/**
 * Reads text aloud, one reply at a time.
 *   prime()                    call inside the tap that opens the conversation:
 *                              Safari only speaks later if it spoke in a tap
 *   speak(text, { onEnd })     onEnd('spoken' | 'no-voice' | 'failed')
 *   stop()                     silence now
 */
function deviceSpeaker() {
  if (!speechSupported()) return null;
  const synth = window.speechSynthesis;
  let run = 0;
  // Voices load late in Chrome; asking early starts that.
  try { synth.getVoices(); } catch { /* none yet */ }

  // Reads one text as reading `mine`; done(how) once, unless stopped.
  const utter = (text, mine, done, langHint) => {
    let over = false;
    const finish = how => {
      if (over || mine !== run) return;
      over = true;
      done(how);
    };
    const say = speakable(text);
    if (!say) { finish('spoken'); return; }
    const lang = langHint || (arabicShare(say) > 0.3 ? 'ar' : 'en');
    let voices = [];
    try { voices = synth.getVoices() || []; } catch { /* none */ }
    const voice = pickVoice(voices, lang);
    // A known list with nothing for this language: it would be read by an
    // English voice as noise, or not at all.
    if (voices.length && !voice) { finish('no-voice'); return; }
    try { synth.cancel(); } catch { /* nothing queued */ }
    const parts = sentences(say);
    let spoke = false;
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice ? voice.lang : SPEAK_LANGS[lang][1];
      if (voice) u.voice = voice;
      u.rate = 1;
      u.onstart = () => { spoke = true; };
      u.onerror = e => {
        if (mine !== run) return;
        const code = e && e.error;
        if (code === 'interrupted' || code === 'canceled') return;
        finish(spoke ? 'spoken' : code === 'language-unavailable' || code === 'voice-unavailable' ? 'no-voice' : 'failed');
      };
      if (i === parts.length - 1) u.onend = () => finish('spoken');
      synth.speak(u);
    });
  };

  return {
    prime() {
      try {
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        synth.speak(u);
      } catch { /* speech will be tried again when there is a reply */ }
    },
    speak(text, { onEnd } = {}) {
      utter(text, ++run, how => onEnd && onEnd(how));
    },
    // A reply read as it is written: each piece of the queue in turn.
    sayAll(queue, { lang, onEnd } = {}) {
      const mine = ++run;
      (async () => {
        for (;;) {
          const text = await queue.next(4000);
          if (mine !== run) return;
          if (text == null) { onEnd && onEnd('spoken'); return; }
          const how = await new Promise(done => utter(text, mine, done, lang));
          if (mine !== run) return;
          if (how !== 'spoken') { onEnd && onEnd(how); return; }
        }
      })();
    },
    // The browser's voice cannot be turned down mid-sentence.
    duck() {},
    // Silent from here; the reply being read gets no onEnd.
    stop() {
      run += 1;
      try { synth.cancel(); } catch { /* nothing to stop */ }
    },
    get speaking() { return !!(synth.speaking || synth.pending); }
  };
}

/** What is to be read aloud of a reply, added a piece at a time while the
 *  reply is written; the speaker takes pieces with next(). */
export function createSpeechQueue() {
  const pending = [];
  let closed = false;
  let wake = null;
  const poke = () => { const w = wake; wake = null; if (w) w(); };
  return {
    add(text) {
      const t = String(text || '').trim();
      if (!t || closed) return;
      pending.push(t);
      poke();
    },
    // Nothing more will be added: reading ends after what is queued.
    close() { closed = true; poke(); },
    // Nothing more is read, not even what is queued.
    cancel() { pending.length = 0; closed = true; poke(); },
    get closed() { return closed; },
    // Every piece waiting, joined up to `max` characters (at least one);
    // waits for one; null once closed and empty.
    async next(max = 360) {
      while (!pending.length) {
        if (closed) return null;
        await new Promise(r => { wake = r; });
      }
      let out = pending.shift();
      while (pending.length && out.length + 1 + pending[0].length <= max) out += ' ' + pending.shift();
      return out;
    },
    putBack(text) {
      const t = String(text || '').trim();
      if (t) pending.unshift(t);
    }
  };
}

/** A whole text as a closed queue. */
export function queueOf(text) {
  const q = createSpeechQueue();
  for (const piece of speechChunks(speakable(text))) q.add(piece);
  q.close();
  return q;
}

// Where the last finished sentence of `text` ends; 0 if none has. A long
// run with no full stop is cut after its last comma or space.
function sentenceEnd(text) {
  for (let i = text.length - 2; i >= 0; i--) {
    if ('.!?؟…\n'.includes(text[i]) && /\s/.test(text[i + 1])) return i + 1;
  }
  if (text.length < 220) return 0;
  const comma = Math.max(text.lastIndexOf('، '), text.lastIndexOf(', '));
  if (comma > 80) return comma + 1;
  const space = text.lastIndexOf(' ');
  return space > 80 ? space : 0;
}

/**
 * A reply being written, said a sentence at a time: take(written) hands out
 * each sentence once it is finished, so the voice starts on the first while
 * the rest is still being written. With { flush: true } (the reply is done,
 * or the advisor has gone to look something up) the words after the last
 * full stop go too. The app does the same (ReplyFeed in speaker.dart).
 */
export function createReplyFeed() {
  let given = 0;
  let text = '';
  return {
    take(written, { flush = false } = {}) {
      const all = speakable(written, 1 << 20);
      text = all;
      if (all.length <= given) return [];
      const rest = all.slice(given);
      const end = flush ? rest.length : sentenceEnd(rest);
      if (end <= 0) return [];
      given += end;
      return sentences(rest.slice(0, end)).flatMap(s => speechChunks(s));
    },
    get text() { return text; },
    // What is not handed out yet ends on a full stop: a finished sentence,
    // held only because nothing has followed it yet.
    get heldAtStop() {
      const rest = text.slice(given).trimEnd();
      return !!rest && '.!?؟…'.includes(rest[rest.length - 1]);
    }
  };
}

/** A reply in pieces cut between sentences: a short first one, so the voice
 *  starts quickly, then up to `max` characters each. */
export function speechChunks(text, first = 160, max = 360) {
  const out = [];
  let current = '';
  for (const s of sentences(text)) {
    const limit = out.length ? max : first;
    if (current && current.length + 1 + s.length > limit) { out.push(current); current = s; }
    else current = current ? `${current} ${s}` : s;
    while (current.length > max) {
      const cut = current.lastIndexOf(' ', max);
      const at = cut > max / 2 ? cut : max;
      out.push(current.slice(0, at).trim());
      current = current.slice(at).trim();
    }
  }
  if (current) out.push(current);
  return out;
}

// A moment of silence, played inside the tap that opens the conversation:
// Safari only lets audio play later if this element played in a tap.
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

/**
 * Reads replies aloud with the advisor's neural voice (/api/ai/speech: a
 * woman's, Jordanian in Arabic) when the site has one configured, a piece at
 * a time with the next piece fetched while one plays; otherwise, or if it
 * fails, with the browser's own voice. The same interface either way:
 *   prime()                    inside the tap that opens the conversation
 *   speak(text, { onEnd })     onEnd('spoken' | 'no-voice' | 'failed')
 *   stop()                     silence now
 */
export function createSpeaker() {
  const device = deviceSpeaker();
  if (typeof window === 'undefined' || typeof window.Audio !== 'function' || typeof fetch !== 'function') return device;
  const audio = new window.Audio();
  audio.preload = 'auto';
  let available = null;
  const ready = fetch('/api/ai/speech', { credentials: 'same-origin' })
    .then(r => (r.ok ? r.json() : null))
    .then(j => { available = !!(j && j.available); })
    .catch(() => { available = false; });
  let run = 0;
  let abort = null;
  let primed = 0;
  // Lets go of the piece playing when the voice is stopped.
  let ending = null;

  const piece = (text, lang, signal) =>
    fetch('/api/ai/speech', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, lang }),
      signal
    }).then(r => {
      if (!r.ok) throw new Error(`speech ${r.status}`);
      return r.blob();
    }).then(b => URL.createObjectURL(b));

  const api = {
    prime() {
      if (device) device.prime();
      // Each later conversation asks again: the answer may have changed, and
      // asking is what has the site warm its voice for the first reply.
      if (primed++ > 0) {
        fetch('/api/ai/speech', { credentials: 'same-origin' })
          .then(r => (r.ok ? r.json() : null))
          .then(j => { available = !!(j && j.available); })
          .catch(() => {});
      }
      try {
        audio.src = SILENCE;
        const p = audio.play();
        if (p && p.catch) p.catch(() => {});
      } catch { /* the first reply will try again */ }
    },
    speak(text, { onEnd } = {}) {
      const say = speakable(text);
      api.sayAll(queueOf(say), { lang: arabicShare(say) > 0.3 ? 'ar' : 'en', onEnd });
    },
    // A reply read as it is written: the first piece as soon as it arrives,
    // each next one made while the one before plays.
    sayAll(queue, { lang = 'en', onEnd } = {}) {
      const mine = ++run;
      let over = false;
      const finish = how => { if (over || mine !== run) return; over = true; onEnd && onEnd(how); };
      const viaDevice = first => {
        if (mine !== run) return;
        if (first) queue.putBack(first);
        if (device) device.sayAll(queue, { lang, onEnd: finish });
        else finish('no-voice');
      };
      // Plays one piece; 'ended', or 'error' when it could not.
      const play = url => new Promise(done => {
        ending = () => done('stopped');
        audio.onended = () => done('ended');
        audio.onerror = () => done('error');
        // Paused by something else (another tab or app taking the audio for
        // a moment, as a microphone opening can on phones): carry on.
        audio.onpause = () => {
          if (mine !== run || audio.ended) return;
          setTimeout(() => {
            if (mine !== run || !audio.paused || audio.ended) return;
            const again = audio.play();
            if (again && again.catch) again.catch(() => {});
          }, 300);
        };
        audio.volume = 1;
        audio.src = url;
        const p = audio.play();
        if (p && p.catch) p.catch(() => done('error'));
      });
      ready.then(async () => {
        if (mine !== run) return;
        if (!available) { viaDevice(); return; }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        abort = ctrl;
        const signal = ctrl && ctrl.signal;
        let text = await queue.next(140);
        if (mine !== run) return;
        if (text == null) { finish('spoken'); return; }
        let made = piece(text, lang, signal);
        for (;;) {
          let url;
          try { url = await made; } catch { viaDevice(text); return; }
          if (mine !== run) { URL.revokeObjectURL(url); return; }
          let nextText = null;
          let nextMade = null;
          const upcoming = queue.next(360).then(t => {
            nextText = t;
            if (t != null && mine === run) { nextMade = piece(t, lang, signal); nextMade.catch(() => {}); }
          });
          const how = await play(url);
          URL.revokeObjectURL(url);
          if (mine !== run) return;
          if (how === 'error') {
            await upcoming;
            if (nextText) queue.putBack(nextText);
            viaDevice(text);
            return;
          }
          await upcoming;
          if (mine !== run) return;
          if (nextText == null) { finish('spoken'); return; }
          text = nextText;
          made = nextMade;
        }
      });
    },
    // Quieter while the person may be starting to talk over it. (Safari on
    // iPhone keeps its volume: there it is the cut-in that silences it.)
    duck(on) {
      try { audio.volume = on ? 0.3 : 1; } catch { /* volume is fixed */ }
    },
    stop() {
      run += 1;
      if (abort) { try { abort.abort(); } catch { /* already done */ } abort = null; }
      try { audio.onended = null; audio.onerror = null; audio.onpause = null; audio.pause(); } catch { /* nothing playing */ }
      if (ending) { const e = ending; ending = null; e(); }
      if (device) device.stop();
    },
    get speaking() { return !audio.paused || !!(device && device.speaking); }
  };
  return api;
}

/* ── Keeping the conversation ────────────────────────────────────────────
   sessionStorage: this tab, until it closes. Long enough for "back" from a
   listing to find the conversation where it was, short enough that a shared
   computer does not keep someone's search. Storage can be full, blocked or
   absent (private windows, embedded browsers); every access is guarded and
   the page works without it. */
const KEY = 'akarat.advisor.v1';
const MAX_BYTES = 900_000;

export function saveThread(state) {
  try {
    let json = JSON.stringify(state);
    // Too big: drop the oldest exchanges until it fits.
    let thread = state.thread || [];
    while (json.length > MAX_BYTES && thread.length > 2) {
      thread = thread.slice(2);
      json = JSON.stringify({ ...state, thread });
    }
    sessionStorage.setItem(KEY, json);
  } catch { /* storage unavailable: the conversation lives in memory only */ }
}

export function loadThread() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && Array.isArray(v.thread) ? v : null;
  } catch {
    return null;
  }
}

export function clearThread() {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing to clear */ }
}
