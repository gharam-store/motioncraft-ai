'use strict';

/* ------------------------------------------------------------------ *
 * S.O — استوديو فيديو AI
 * التوليد حقيقي: LTX-Video (فيديو) + FLUX (صور) عبر Hugging Face Spaces المجانية،
 * والتجميع على الجهاز بـ WebCodecs + mp4-muxer (من غير سيرفر ومن غير رفع ملفات).
 * ------------------------------------------------------------------ */

const LTX_SPACE  = 'lightricks-ltx-video-distilled.hf.space';
const FLUX_SPACE = 'black-forest-labs-flux-1-schnell.hf.space';
const CORE_BASE  = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd';
const FFMPEG_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd';
const NEGATIVE   = 'blurry, low quality, distorted, deformed, extra limbs, extra fingers, warped face, duplicate subject, text, subtitles, watermark, logo, flicker, jittery motion, oversaturated, harsh contrast, cluttered background';

const SIZES = {
  '16:9': { fast: [832, 480],  good: [1024, 576] },
  '9:16': { fast: [480, 832],  good: [576, 1024] },
  '1:1':  { fast: [640, 640],  good: [768, 768] }
};

const STYLES = {
  cozy:      { label: 'دافي وهادي', en: 'cozy warm interior, soft window light, cream and beige palette, shallow depth of field, 35mm film, calm quiet atmosphere' },
  daily:     { label: 'حياة يومية', en: 'slice of life photo, natural daylight, candid moment, soft muted colors, 50mm lens, realistic detail' },
  cinematic: { label: 'سينمائي',    en: 'cinematic film still, soft rim light, anamorphic look, shallow depth of field, 35mm, filmic color grade' },
  clean:     { label: 'نضيف وبسيط', en: 'clean minimal composition, soft studio light, pastel palette, smooth surfaces, high detail' },
  realistic: { label: 'واقعي',      en: 'photorealistic, natural daylight, sharp focus, true to life colors, fine detail' },
  cartoon:   { label: 'كرتون',      en: '3d cartoon style, soft rounded shapes, warm studio lighting, vibrant but soft colors' },
  anime:     { label: 'أنمي',       en: 'anime illustration, cel shading, hand painted background, soft light' },
  neon:      { label: 'نيون',       en: 'cyberpunk neon lighting, night scene, glowing reflections, moody dark background' },
  vintage:   { label: 'قديم',       en: 'vintage 1970s film look, warm faded colors, light grain, soft contrast' },
  none:      { label: 'من غير نمط', en: '' }
};
const MOTIONS = {
  calm:   { label: 'هادي',  en: 'slow gentle motion, steady camera, calm atmosphere' },
  medium: { label: 'متوسط', en: 'smooth natural motion' },
  fast:   { label: 'سريع',  en: 'dynamic motion, energetic movement' }
};
const CAMERAS = {
  zoom_in:   { label: 'زوم داخل',   en: 'slow camera push in' },
  zoom_out:  { label: 'زوم برّه',   en: 'slow camera pull out' },
  pan_right: { label: 'بان يمين',   en: 'camera pans right slowly' },
  pan_left:  { label: 'بان شمال',   en: 'camera pans left slowly' },
  pan_up:    { label: 'بان لفوق',   en: 'camera tilts up slowly' },
  pan_down:  { label: 'بان لتحت',   en: 'camera tilts down slowly' },
  still:     { label: 'ثابتة',      en: 'locked off camera' }
};

const XFADE = { fade: 'fade', slide: 'slideleft', none: null };
const T_FADE = 0.8;
const SCENE_LEN = 6.5;

const state = {
  mode: 'single',
  aspect: '9:16',
  quality: 'fast',
  style: 'cozy',
  motion: 'calm',
  duration: 4,
  target: 60,
  transition: 'fade',
  reuse: true,
  token: '',
  tokenPersist: false,
  scenes: [],
  busy: false,
  lastBlobUrl: null,
  lastArgs: null,
  lastStillSource: ''
};

/* ----------------------------- utilities ----------------------------- */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const hasArabic = (t) => /[\u0600-\u06FF]/.test(t || '');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

function fmtSec(n) { return (Math.round(n * 10) / 10).toFixed(1); }

/* --------------------------- quota estimate -------------------------- */

/* رصيدين منفصلين في اليوم: واحد للفيديو المتولّد وواحد للصور.
   الأرقام تقدير محلي على الجهاز؛ الحد الحقيقي على سيرفرات Hugging Face لكل IP. */
const Q_LIMIT = { video: 40, stills: 80 };
const OWNER_HASH = '0112a449a5ce7355439515c679a24fa21cfd3f95ea62bd24ada10a61055a8d7b';

function qDay() { return new Date().toISOString().slice(0, 10); }
function qKey(mode) { return 'so_q_' + mode + '_' + qDay(); }
function qUsed(mode) { return Number(lsGet(qKey(mode)) || 0); }
function qLimit(mode) { return Math.round(Q_LIMIT[mode] * (state.token ? 2.5 : 1)); }
function qAdd(mode, sec) { lsSet(qKey(mode), String(Math.round(qUsed(mode) + sec))); renderQuota(); }
function qAddSplit(stills, aiSec) {
  if (aiSec > 0) qAdd('video', aiSec);
  if (stills > 0) qAdd('stills', stills * 3);
}

function isOwner() { try { return lsGet('so_owner') === '1'; } catch (e) { return false; } }

function renderQuota() {
  const owner = isOwner();
  [['video', '#qVideoFill', '#qVideoLeft'], ['stills', '#qStillsFill', '#qStillsLeft']].forEach(function (r) {
    const used = qUsed(r[0]), lim = Math.max(1, qLimit(r[0])), left = Math.max(0, lim - used);
    const f = $(r[1]);
    if (f) f.style.width = Math.min(100, Math.round((used / lim) * 100)) + '%';
    const l = $(r[2]);
    if (l) l.textContent = owner ? 'من غير حد' : ('فاضل ~' + left + ' ث');
  });

  const lv = Math.max(0, qLimit('video') - qUsed('video'));
  const ls2 = Math.max(0, qLimit('stills') - qUsed('stills'));
  const aiSec = Math.floor(lv / 14.4) * 4;
  const stills = Math.floor(ls2 / 3);
  let line = 'رصيد الفيديو يكفي ~' + aiSec + ' ث فيديو متولّد. ';
  line += 'رصيد الصور يكفي ' + stills + ' صورة، تعمل منها ~' + Math.round(stills * 2 * 4.5) + ' ث فيديو بحركة كاميرا.';
  if (owner) line = 'وضع المالك مفعّل: العدّاد المحلي مش بيمنعك، لكن حد Hugging Face الحقيقي لسه شغال.';
  const ql = $('#quotaLine');
  if (ql) ql.textContent = line;
  const ts = $('#tokState');
  if (ts) ts.textContent = state.token ? (state.tokenPersist ? 'محطوط على الجهاز' : 'محطوط لهذه الجلسة') : 'مش محطوط';
}

async function sha256hex(str) {
  const buf = new TextEncoder().encode(str);
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(dig)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
}

async function tryOwner(code) {
  const msg = $('#ownerMsg');
  try {
    const hh = await sha256hex((code || '').trim());
    if (hh === OWNER_HASH) {
      lsSet('so_owner', '1');
      if (msg) msg.textContent = 'وضع المالك اتفعّل على الجهاز ده.';
      renderQuota();
      return true;
    }
    if (msg) msg.textContent = 'الكود مش مظبوط.';
  } catch (e) {
    if (msg) msg.textContent = 'المتصفح ده مش بيسمح بالتحقق من الكود.';
  }
  return false;
}

/* ------------------------------- sizes ------------------------------- */

function outSize(longEdgeCap) {
  const q = state.quality === 'good' ? 'good' : 'fast';
  let [W, H] = SIZES[state.aspect][q];
  if (longEdgeCap) {
    const maxEdge = Math.max(W, H);
    if (maxEdge > longEdgeCap) {
      const k = longEdgeCap / maxEdge;
      W = Math.round(W * k / 16) * 16;
      H = Math.round(H * k / 16) * 16;
    }
  }
  return [W, H];
}

/* --------------------------- prompt building ------------------------- */

function cleanText(t) {
  return String(t || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!-]+|[\s,.;:!-]+$/g, '')
    .slice(0, 320);
}

/* نفس بلوك النمط في كل مشهد = شكل موحّد للفيديو كله */
function styleBlock() {
  const st = STYLES[state.style] && STYLES[state.style].en ? STYLES[state.style].en : '';
  const mo = MOTIONS[state.motion] ? MOTIONS[state.motion].en : '';
  return [st, mo].filter(Boolean).join(', ');
}

/* الوصف بيتعاد صياغته بشكل سينمائي قصير وملموس:
   موضوع واحد واضح + كادر + إضاءة + حركة كاميرا + نمط + جودة. */
function rewritePrompt(subject, camEn) {
  const bits = [];
  const sub = cleanText(subject);
  if (sub) bits.push(sub);
  bits.push('single clear subject, medium shot, uncluttered background');
  bits.push('soft natural lighting, gentle shadows');
  if (camEn) bits.push(camEn);
  const sb = styleBlock();
  if (sb) bits.push(sb);
  bits.push('high detail, sharp focus, natural colors, no text, no watermark');
  return bits.join(', ');
}

function buildPrompt(base) {
  return rewritePrompt(base, null);
}

/* ---------------------------- translation ---------------------------- */

const trCache = {};
async function toEnglish(text) {
  if (!hasArabic(text)) return text;
  const key = text.slice(0, 200);
  if (trCache[key]) return trCache[key];
  const url = 'https://text.pollinations.ai/' + encodeURIComponent(
    'Translate this Arabic text to English for a video generation prompt. Reply with the English translation only, no quotes, no explanation: ' + text
  );
  const res = await fetch(url, { method: 'GET' });
  if (!res.ok) throw new Error('translate ' + res.status);
  const out = (await res.text()).trim().replace(/^["']|["']$/g, '');
  if (!out || hasArabic(out)) throw new Error('translate bad');
  trCache[key] = out;
  return out;
}

/* ------------------------- gradio space client ----------------------- */

async function spaceCall(space, api, data, onNote, timeoutMs) {
  // التوكن بيتحط بس على سيرفرات Hugging Face، ومش بيتبعت لأي دومين تاني
  const token = /(^|\.)hf\.space$/.test(space) ? state.token : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 480000);
  const started = Date.now();

  try {
    const post = await fetch('https://' + space + '/gradio_api/call/' + api, {
      method: 'POST', headers, body: JSON.stringify({ data }), signal: ctrl.signal
    });
    if (!post.ok) throw new Error('POST ' + post.status + ' ' + (await post.text()).slice(0, 200));
    const { event_id } = await post.json();

    const res = await fetch('https://' + space + '/gradio_api/call/' + api + '/' + event_id, {
      headers: token ? { Authorization: 'Bearer ' + token } : {}, signal: ctrl.signal
    });
    if (!res.ok) throw new Error('SSE ' + res.status);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let result = null;
    let errored = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let ev = 'message', dataLine = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (ev === 'complete') {
          try { result = JSON.parse(dataLine); } catch (e) { result = null; }
        } else if (ev === 'error') {
          errored = true;
        } else if (dataLine && dataLine !== 'null') {
          try {
            const d = JSON.parse(dataLine);
            if (d && d.msg && onNote) onNote(d.msg);
          } catch (e) {}
        }
      }
    }

    if (result) return result;
    const fast = Date.now() - started < 2500;
    const err = new Error(errored ? 'space-error' : 'space-empty');
    err.fast = fast;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ LTX call ----------------------------- */

async function ltxClip(promptEn, dur, sd, onNote) {
  const [W, H] = outSize(1280);
  const d = clamp(dur, 0.5, 8.5);
  const data = [
    promptEn, NEGATIVE, null, null, H, W, 'text-to-video',
    Number(d.toFixed(2)), 9, sd, false, 1.0, true
  ];
  const out = await spaceCall(LTX_SPACE, 'text_to_video', data, onNote, 600000);
  const file = out && out[0] && out[0].video;
  if (!file || !file.url) throw new Error('no-video');
  return fetchBlob(file.url);
}

/* مصدر الفيديو المجاني الوحيد المتاح من غير مفتاح هو سيرفر LTX.
   بنعيد المحاولة مرة واحدة لو السيرفر مشغول، وبنسكت عن التكرار لو السبب رصيد. */
async function generateClip(promptEn, dur, sd, onNote) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await ltxClip(promptEn, dur, sd, onNote);
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e);
      if ((e && e.fast) || /quota|exceeded|limit|rate/i.test(msg)) break;
      if (attempt === 0) {
        if (onNote) onNote('السيرفر مشغول، بنعيد المحاولة بعد شوية…');
        await sleep(15000);
      }
    }
  }
  throw lastErr;
}

/* ----------------------------- FLUX call ----------------------------- */

function stillSize() {
  const q = SIZES[state.aspect]['good'];
  return [q[0], q[1]];
}

async function fluxStill(promptEn, sd) {
  const [W, H] = stillSize();
  const data = [promptEn, sd, false, W, H, 4];
  const out = await spaceCall(FLUX_SPACE, 'infer', data, null, 300000);
  const file = out && out[0];
  if (!file || !file.url) throw new Error('no-image');
  return fetchBlob(file.url);
}

/* مصدر تاني مستقل تماماً عن رصيد Hugging Face: Pollinations (بدون مفتاح).
   محدود بصورة كل 45 ثانية لكل IP، فبيستخدم كبديل لما FLUX يقع أو رصيده يخلص. */
async function pollStill(promptEn, sd, onNote) {
  const [W, H] = stillSize();
  const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(promptEn).slice(0, 1200) +
    '?width=' + W + '&height=' + H + '&nologo=true&seed=' + (sd % 100000);
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { cache: 'no-store' });
    if (r.ok) {
      const b = await r.blob();
      if (b && b.size > 2000) return b;
      last = 'poll empty';
    } else {
      last = 'poll ' + r.status;
      if (![402, 429, 500, 502, 503].includes(r.status)) throw new Error(last);
      let wait = 20;
      const ra = r.headers.get('retry-after');
      if (ra && !isNaN(Number(ra))) wait = Math.min(45, Math.max(8, Number(ra)));
      if (onNote && attempt < 2) onNote('المصدر البديل مشغول، بنستنى ' + wait + ' ث ونعيد…');
      await sleep(wait * 1000);
    }
  }
  throw new Error(last || 'poll failed');
}

const IMAGE_PROVIDERS = [
  { label: 'FLUX schnell', run: fluxStill },
  { label: 'Pollinations', run: pollStill }
];

async function generateStill(promptEn, sd, onNote) {
  let lastErr = null;
  for (let i = 0; i < IMAGE_PROVIDERS.length; i++) {
    const prov = IMAGE_PROVIDERS[i];
    try {
      const b = await prov.run(promptEn, sd, onNote);
      state.lastStillSource = prov.label;
      return b;
    } catch (e) {
      lastErr = e;
      if (i + 1 < IMAGE_PROVIDERS.length && onNote) {
        onNote('مصدر الصور «' + prov.label + '» مش متاح، بنجرّب «' + IMAGE_PROVIDERS[i + 1].label + '»…');
      }
    }
  }
  throw lastErr || new Error('no-image');
}

async function fetchBlob(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('file ' + r.status);
  return r.blob();
}

/* ------------------------------ ffmpeg ------------------------------- */

let ffmpegInstance = null;
let ffmpegProgress = null;

async function getFFmpeg(onProgress) {
  ffmpegProgress = onProgress || null;
  if (ffmpegInstance) return ffmpegInstance;
  const { FFmpeg } = FFmpegWASM;
  const { toBlobURL } = FFmpegUtil;
  const ff = new FFmpeg();
  ff.on('progress', (e) => { if (ffmpegProgress) ffmpegProgress(e.progress || 0); });
  await ff.load({
    coreURL: await toBlobURL(CORE_BASE + '/ffmpeg-core.js', 'text/javascript'),
    wasmURL: await toBlobURL(CORE_BASE + '/ffmpeg-core.wasm', 'application/wasm'),
    classWorkerURL: await toBlobURL(FFMPEG_BASE + '/814.ffmpeg.js', 'text/javascript')
  });
  ffmpegInstance = ff;
  return ff;
}

function cameraExpr(cam, dur, fps) {
  const frames = Math.max(2, Math.round(dur * fps));
  const amt = state.motion === 'calm' ? 0.12 : state.motion === 'fast' ? 0.30 : 0.20;
  const cx = 'iw/2-(iw/zoom/2)';
  const cy = 'ih/2-(ih/zoom/2)';
  switch (cam) {
    case 'zoom_in':   return { z: 'min(1+' + amt + '*on/' + frames + ',' + (1 + amt) + ')', x: cx, y: cy };
    case 'zoom_out':  return { z: 'max(' + (1 + amt) + '-' + amt + '*on/' + frames + ',1)', x: cx, y: cy };
    case 'pan_right': return { z: '1.18', x: '(iw-iw/zoom)*(on/' + frames + ')', y: cy };
    case 'pan_left':  return { z: '1.18', x: '(iw-iw/zoom)*(1-on/' + frames + ')', y: cy };
    case 'pan_up':    return { z: '1.18', x: cx, y: '(ih-ih/zoom)*(1-on/' + frames + ')' };
    default:          return { z: '1', x: '0', y: '0' };
  }
}

/* Pure: builds the ffmpeg argument list. Tested against native ffmpeg. */
function buildAssemblyArgs(scenes, opts) {
  const W = opts.W, H = opts.H, fps = opts.fps || 24;
  const T = opts.transition === 'none' ? 0 : T_FADE;
  const args = ['-y'];
  let idx = 0;
  const mediaIdx = [];
  scenes.forEach((s, i) => {
    if (s.type === 'image') {
      args.push('-loop', '1', '-framerate', String(fps), '-t', s.dur.toFixed(3), '-i', 's' + i + '.jpg');
    } else {
      args.push('-i', 'c' + i + '.mp4');
    }
    mediaIdx.push(idx++);
  });
  const capIdx = {};
  scenes.forEach((s, i) => {
    if (s.hasCaption) { args.push('-i', 'k' + i + '.png'); capIdx[i] = idx++; }
  });

  const parts = [];
  scenes.forEach((s, i) => {
    let chain;
    if (s.type === 'image') {
      const z = cameraExpr(s.camera, s.dur, fps);
      chain = '[' + mediaIdx[i] + ':v]scale=' + (W * 2) + ':' + (H * 2) +
        ':force_original_aspect_ratio=increase,crop=' + (W * 2) + ':' + (H * 2) +
        ',zoompan=z=\'' + z.z + '\':x=\'' + z.x + '\':y=\'' + z.y + '\':d=1:s=' + W + 'x' + H +
        ':fps=' + fps + ',trim=duration=' + s.dur.toFixed(3) + ',setpts=PTS-STARTPTS';
    } else {
      chain = '[' + mediaIdx[i] + ':v]scale=' + W + ':' + H +
        ':force_original_aspect_ratio=increase,crop=' + W + ':' + H +
        ',fps=' + fps + ',trim=duration=' + s.dur.toFixed(3) + ',setpts=PTS-STARTPTS';
    }
    if (capIdx[i] !== undefined) {
      parts.push(chain + '[p' + i + ']');
      parts.push('[p' + i + '][' + capIdx[i] + ':v]overlay=0:0[v' + i + ']');
    } else {
      parts.push(chain + '[v' + i + ']');
    }
  });

  let last = 'v0';
  if (scenes.length > 1) {
    if (T > 0) {
      let off = 0;
      for (let i = 1; i < scenes.length; i++) {
        off += scenes[i - 1].dur - T;
        parts.push('[' + last + '][v' + i + ']xfade=transition=' + opts.xfade +
          ':duration=' + T + ':offset=' + off.toFixed(3) + '[x' + i + ']');
        last = 'x' + i;
      }
    } else {
      const ins = scenes.map((_, i) => '[v' + i + ']').join('');
      parts.push(ins + 'concat=n=' + scenes.length + ':v=1:a=0[cx]');
      last = 'cx';
    }
  }
  parts.push('[' + last + ']format=yuv420p[vout]');

  args.push('-filter_complex', parts.join(';'),
    '-map', '[vout]', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26',
    '-movflags', '+faststart', 'out.mp4');
  return args;
}

async function assemble(scenes, opts, onProgress) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('no-webcodecs');
  }
  const mod = await import('https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.1/build/mp4-muxer.mjs');
  const Muxer = mod.Muxer, ArrayBufferTarget = mod.ArrayBufferTarget;

  const W = opts.W, H = opts.H, fps = opts.fps || 24;
  const T = opts.transition === 'none' ? 0 : T_FADE;

  const starts = [];
  let acc = 0;
  scenes.forEach((s, i) => {
    starts.push(acc);
    acc += s.dur - (i < scenes.length - 1 ? T : 0);
  });
  const total = acc;
  const totalFrames = Math.max(1, Math.round(total * fps));

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  // جهّز المصادر
  const src = [];
  for (const s of scenes) {
    if (s.type === 'image') {
      const bmp = await createImageBitmap(s.stillBlob);
      src.push({ kind: 'image', bmp: bmp });
    } else {
      const v = document.createElement('video');
      v.src = URL.createObjectURL(s.clipBlob);
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video-decode')); });
      src.push({ kind: 'video', v: v });
    }
  }
  const caps = [];
  for (const s of scenes) caps.push(s.hasCaption && s.captionBlob ? await createImageBitmap(s.captionBlob) : null);

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: W, height: H },
    fastStart: 'in-memory'
  });
  let encError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { encError = e; } },
    error: (e) => { encError = e; }
  });
  const bitrate = Math.max(800000, Math.round(W * H * fps * 0.10));
  const cfg = { codec: 'avc1.42001f', width: W, height: H, bitrate: bitrate, framerate: fps };
  const support = await VideoEncoder.isConfigSupported(cfg);
  if (!support.supported) throw new Error('no-avc');
  encoder.configure(cfg);

  const frameUs = Math.round(1e6 / fps);

  for (let f = 0; f < totalFrames; f++) {
    const t = f / fps;
    let i = 0;
    for (let k = 0; k < scenes.length; k++) if (t >= starts[k]) i = k;
    const local = t - starts[i];

    await drawScene(ctx, scenes[i], src[i], local, W, H);

    const overlapStart = scenes[i].dur - T;
    if (i + 1 < scenes.length && T > 0 && local > overlapStart) {
      const p = Math.min(1, (local - overlapStart) / T);
      const local2 = t - starts[i + 1];
      ctx.save();
      ctx.globalAlpha = p;
      await drawScene(ctx, scenes[i + 1], src[i + 1], local2, W, H);
      ctx.restore();
    }
    gradeFrame(ctx, W, H);
    if (caps[i]) ctx.drawImage(caps[i], 0, 0, W, H);

    if (encError) throw encError;
    const frame = new VideoFrame(canvas, { timestamp: Math.round(f * frameUs), duration: frameUs });
    encoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
    frame.close();

    if (f % 8 === 0) {
      if (onProgress) onProgress(f / totalFrames);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  await encoder.flush();
  encoder.close();
  if (encError) throw encError;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

let gradeCanvas = null;
function gradeFrame(ctx, W, H) {
  if (!gradeCanvas || gradeCanvas.width !== W || gradeCanvas.height !== H) {
    gradeCanvas = document.createElement('canvas');
    gradeCanvas.width = W; gradeCanvas.height = H;
    const g = gradeCanvas.getContext('2d');
    const rad = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.28, W / 2, H / 2, Math.max(W, H) * 0.75);
    rad.addColorStop(0, 'rgba(0,0,0,0)');
    rad.addColorStop(1, 'rgba(30,20,14,0.20)');
    g.fillStyle = rad;
    g.fillRect(0, 0, W, H);
  }
  ctx.drawImage(gradeCanvas, 0, 0);
}

function coverRect(iw, ih, W, H, zoom, panX, panY) {
  const base = Math.max(W / iw, H / ih);
  const s = base * zoom;
  const dw = iw * s, dh = ih * s;
  let dx = (W - dw) / 2, dy = (H - dh) / 2;
  if (panX !== null) dx = (W - dw) * panX;
  if (panY !== null) dy = (H - dh) * panY;
  return { dx: dx, dy: dy, dw: dw, dh: dh };
}

async function drawScene(ctx, scene, source, local, W, H) {
  const dur = Math.max(0.2, scene.dur);
  const p = Math.min(1, Math.max(0, local / dur));
  const amt = state.motion === 'calm' ? 0.07 : state.motion === 'fast' ? 0.20 : 0.13;
  const e = p * p * (3 - 2 * p); // easing ناعم: بداية ونهاية هادية
  let zoom = 1, panX = null, panY = null;
  switch (scene.camera) {
    case 'zoom_in': zoom = 1 + amt * e; break;
    case 'zoom_out': zoom = 1 + amt * (1 - e); break;
    case 'pan_right': zoom = 1.10; panX = e; break;
    case 'pan_left': zoom = 1.10; panX = 1 - e; break;
    case 'pan_up': zoom = 1.10; panY = 1 - e; break;
    case 'pan_down': zoom = 1.10; panY = e; break;
    default: break;
  }
  if (source.kind === 'image') {
    const r = coverRect(source.bmp.width, source.bmp.height, W, H, zoom, panX, panY);
    ctx.drawImage(source.bmp, r.dx, r.dy, r.dw, r.dh);
  } else {
    const v = source.v;
    const target = Math.min(local, Math.max(0, (v.duration || dur) - 0.05));
    if (Math.abs(v.currentTime - target) > 0.02) {
      await new Promise((res) => {
        let done = false;
        const finish = () => { if (done) return; done = true; v.removeEventListener('seeked', finish); res(); };
        v.addEventListener('seeked', finish);
        try { v.currentTime = target; } catch (e) { finish(); }
        setTimeout(finish, 600);
      });
    }
    const vw = v.videoWidth || W, vh = v.videoHeight || H;
    const r = coverRect(vw, vh, W, H, zoom, panX, panY);
    ctx.drawImage(v, r.dx, r.dy, r.dw, r.dh);
  }
}

/* ----------------------------- captions ------------------------------ */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function makeCaptionPng(text, W, H) {
  if (!text) return null;
  try { await document.fonts.load('700 40px Cairo'); } catch (e) {}
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  ctx.direction = 'rtl';
  const size = Math.max(18, Math.round(Math.min(W, H) * 0.058));
  ctx.font = '700 ' + size + 'px Cairo, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxW = W * 0.84;
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; }
    else line = t;
  }
  if (line) lines.push(line);
  if (!lines.length) return null;

  const lh = size * 1.45;
  const blockH = lines.length * lh;
  const pad = size * 0.55;
  const y0 = H - blockH - Math.round(H * 0.07) - pad * 0.4;
  const maxLineW = Math.max.apply(null, lines.map(l => ctx.measureText(l).width));
  const bw = Math.min(W * 0.92, maxLineW + pad * 2);

  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  roundRect(ctx, (W - bw) / 2, y0 - pad * 0.5, bw, blockH + pad, 14);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y0 + lh * i + lh / 2));

  return await new Promise(res => c.toBlob(b => res(b), 'image/png'));
}

/* ------------------------------- errors ------------------------------ */

function humanError(err) {
  const raw = String((err && err.message) || err || '');
  if (/AbortError/.test(raw)) return 'الطلب خد وقت طويل قوي واتلغى. جرّب مدة أقل أو مشاهد أقل.';
  if (err && err.fast) {
    if (isOwner()) {
      return 'سيرفر التوليد المجاني وصل لحدّه اليومي للجهاز ده. الحد ده بتاع السيرفر نفسه، مش بتاع الموقع ومش بتاعك: وضع المالك شايل حدود الموقع كلها، لكنه مش بيقدر يزود رصيد السيرفر. عشان تكمّلي دلوقتي: حطي توكن Hugging Face (بيرفع الحد)، أو حوّلي لـ«صور بس» بزر واحد.';
    }
    return 'سيرفر التوليد رفض الطلب على طول. أشهر سبب: رصيد السيرفر المجاني اليومي خلص (حد لكل جهاز، وبيترجع بعد 24 ساعة من أول استخدام)، أو السيرفر مشغول. جرّب تاني بعد شوية، أو حط توكن Hugging Face مجاني فوق عشان يبقى عندك رصيد أكبر.';
  }
  if (/space-error|space-empty|no-video|no-image/.test(raw)) {
    return 'الموديل رجع من غير نتيجة. غالباً الرصيد خلص أو السيرفر مشغول. جرّب تاني، ولو اتكرر استنى شوية.';
  }
  if (/^poll/.test(raw)) return 'مصدر الصور البديل مشغول دلوقتي (حد مجاني لكل جهاز). استنى دقيقة وجرّب تاني، أو جرّب وصف أقصر.';
  if (/translate/.test(raw)) return 'مقدرتش أترجم الوصف للإنجليزي (خدمة الترجمة المجانية محدودة). هستخدم وصفك زي ما هو.';
  if (/Failed to fetch|NetworkError|Load failed/.test(raw)) return 'مش قادر أوصل للسيرفر. اتأكد من النت وجرّب تاني.';
  if (/no-webcodecs|no-avc/.test(raw)) return 'المتصفح ده مش بيدعم تركيب الفيديو (WebCodecs). جرّب كروم على أندرويد أو سفاري 17+، أو نزّل مشهد واحد بدل مشاهد متعددة.';
  if (/video-decode/.test(raw)) return 'مش عارف أقرا واحد من فيديوهات المشاهد. جرّب تعمل المشهد تاني.';
  if (/ffmpeg exit/.test(raw)) return 'التجميع فشل على الجهاز: ' + raw + '. جرّب مشاهد أقل أو مدة أقل.';
  return 'حصل خطأ: ' + raw.slice(0, 200);
}

/* ------------------------------- UI ---------------------------------- */

function renderChips() {
  $('#styleChips').innerHTML = Object.keys(STYLES).map(k =>
    '<button class="chip' + (state.style === k ? ' on' : '') + '" data-style="' + k + '">' + STYLES[k].label + '</button>'
  ).join('');
  $('#motionChips').innerHTML = Object.keys(MOTIONS).map(k =>
    '<button class="chip' + (state.motion === k ? ' on' : '') + '" data-motion="' + k + '">' + MOTIONS[k].label + '</button>'
  ).join('');

  const durChips = state.mode === 'single' ? [2, 3, 4, 6, 8]
    : (state.mode === 'stills' ? [30, 60, 90, 120] : [30, 60, 120]);
  $('#durLabel').textContent = state.mode === 'single' ? 'المدة (ثانية)' : 'مدة الفيديو النهائية';
  $('#durChips').innerHTML = durChips.map(d =>
    '<button class="chip' + ((state.mode === 'single' ? state.duration : state.target) === d ? ' on' : '') +
    '" data-dur="' + d + '">' + d + (state.mode === 'single' ? 'ث' : 'ث') + '</button>'
  ).join('');

  $$('#aspectChips .chip').forEach(b => b.classList.toggle('on', b.dataset.aspect === state.aspect));
  $$('#qualityChips .chip').forEach(b => b.classList.toggle('on', b.dataset.q === state.quality));
}

function sceneDuration() {
  const n = Math.max(1, state.scenes.length);
  const T = state.transition === 'none' ? 0 : T_FADE;
  const raw = (state.target + (n - 1) * T) / n;
  return clamp(raw, 1.5, 8.4);
}

function totalDuration() {
  const T = state.transition === 'none' ? 0 : T_FADE;
  const sum = state.scenes.reduce((a, s) => a + s.dur, 0);
  return Math.max(0, sum - T * Math.max(0, state.scenes.length - 1));
}

function rebuildScenes() {
  const n = clamp(Math.round(state.target / SCENE_LEN), 2, 24);
  const dur = sceneDuration();
  const cams = Object.keys(CAMERAS).filter(k => k !== 'still');
  state.scenes = Array.from({ length: n }, (_, i) => ({
    prompt: '',
    type: 'image',
    camera: cams[i % cams.length],
    caption: '',
    dur: dur
  }));
  applyDurations();
}

function applyDurations() {
  const n = Math.max(1, state.scenes.length);
  const T = state.transition === 'none' ? 0 : T_FADE;
  const dur = clamp((state.target + (n - 1) * T) / n, 1.5, 8.4);
  state.scenes.forEach(s => { s.dur = dur; });
}

function renderScenes() {
  const box = $('#sceneList');
  box.innerHTML = '';
  state.scenes.forEach((s, i) => {
    const d = document.createElement('div');
    d.className = 'scene';
    d.dataset.i = String(i);
    d.innerHTML =
      '<div class="scene-head"><span class="num">مشهد ' + (i + 1) + '</span>' +
      '<span>' + fmtSec(s.dur) + ' ث</span>' +
      (state.scenes.length > 2 ? '<button class="del" data-del="' + i + '">حذف</button>' : '') +
      '</div>' +
      '<textarea data-f="prompt" placeholder="وصف المشهد (لو فاضي هياخد الوصف الأساسي)"></textarea>' +
      '<div class="mini">' +
      '<select data-f="type"' + (state.mode === 'stills' ? ' disabled' : '') + '>' +
      '<option value="image">صورة متحركة (رخيص)</option>' +
      '<option value="ai">فيديو AI (رصيد أكتر)</option>' +
      '</select>' +
      '<select data-f="camera">' +
      Object.keys(CAMERAS).map(k => '<option value="' + k + '">' + CAMERAS[k].label + '</option>').join('') +
      '</select>' +
      '</div>' +
      '<div class="mini"><input data-f="caption" placeholder="كلام على الشاشة (اختياري)"></div>';

    d.querySelector('[data-f="prompt"]').value = s.prompt;
    d.querySelector('[data-f="type"]').value = s.type;
    d.querySelector('[data-f="camera"]').value = s.camera;
    d.querySelector('[data-f="caption"]').value = s.caption;
    box.appendChild(d);
  });

  const tl = $('#timeline');
  tl.innerHTML = state.scenes.map((s, i) =>
    '<div class="tl' + (s.type === 'ai' ? ' ai' : '') + '" style="flex:' + s.dur + '">' + (i + 1) + '</div>'
  ).join('');

  $('#sceneInfo').textContent =
    state.scenes.length + ' مشهد × ' + fmtSec(sceneDuration()) + ' ث = فيديو ' + fmtSec(totalDuration()) +
    ' ث تقريباً، مع ' + (state.transition === 'none' ? 'من غير انتقالات' : 'انتقال ' + (state.transition === 'fade' ? 'تلاشي' : 'انزلاق') + ' ' + T_FADE + ' ث');
  renderEstimate();
}

function countCalls() {
  const scenes = state.mode === 'single' ? [] : state.scenes;
  const ai = scenes.filter(s => s.type === 'ai');
  const img = scenes.filter(s => s.type === 'image');
  let stills = img.length;
  if (state.reuse && img.length > 3) stills = Math.ceil(img.length / 3);
  let sec = stills * 3;
  ai.forEach(s => { sec += 4 + Math.min(s.dur, 8.5) * 2.6; });
  if (state.mode === 'single') sec = 4 + state.duration * 2.6;
  return { stills: stills, ai: ai.length, sec: Math.round(sec) };
}

function renderEstimate() {
  const c = countCalls();
  let txt;
  if (state.mode === 'single') {
    txt = 'تقدير: ~' + c.sec + ' ث من رصيدك المجاني (حوالي 120 ث في اليوم لكل زائر). الفيديو المتولّد بالكامل هو اللي بياكل الرصيد بسرعة.';
  } else {
    txt = 'تقدير: ~' + c.sec + ' ث من رصيدك (' + c.stills + ' صورة + ' + c.ai + ' فيديو AI) لفيديو ' + fmtSec(totalDuration()) + ' ث.';
    if (c.ai > 0) txt += ' المشاهد اللي نوعها «فيديو AI» هي اللي بتاكل الرصيد.';
    else txt += ' الصور رخيصة، والطريقة دي بتخليك تطلع دقايق فيديو مش ثواني.';
  }
  $('#estimate').textContent = txt;
}

function setMode(m) {
  state.mode = m;
  $$('#modeBar button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $('#scenesCard').hidden = m === 'single';
  if (m === 'stills' && state.target < 30) state.target = 60;
  if (m !== 'single') {
    if (!state.scenes.length) rebuildScenes();
    if (m === 'stills') state.scenes.forEach(s => { s.type = 'image'; });
    renderScenes();
  }
  renderChips();
  renderEstimate();
}

/* ---------------------------- progress ------------------------------- */

function steps(list) {
  $('#progressCard').hidden = false;
  $('#steps').innerHTML = list.map((s, i) =>
    '<li data-i="' + i + '"><span class="ic">•</span><span>' + s + '</span></li>'
  ).join('');
}
function stepState(i, st) {
  const li = $('#steps li[data-i="' + i + '"]');
  if (!li) return;
  li.className = st;
  li.querySelector('.ic').textContent = st === 'done' ? '✓' : st === 'active' ? '' : '•';
  if (st === 'active') {
    const sp = document.createElement('span');
    sp.className = 'spin';
    li.querySelector('.ic').appendChild(sp);
  }
}
function setBar(p) { $('#bar').style.width = Math.round(clamp(p, 0, 1) * 100) + '%'; }
function note(t) { $('#progNote').textContent = t || ''; }
function showError(msg) {
  const old = $('#progressCard .err');
  if (old) old.remove();
  const d = document.createElement('div');
  d.className = 'err';
  d.textContent = msg;

  // لو المشكلة رصيد والسيرفر رفض: اعرض زر تحويل فوري لوضع الصور
  const quotaish = /رصيد|حدّه|حد السيرفر|سيرفر التوليد|quota/i.test(msg);
  if (quotaish && state.mode !== 'stills') {
    const sw = document.createElement('button');
    sw.className = 'btn primary2';
    sw.style.marginTop = '10px';
    sw.textContent = 'حوّل لـ«صور بس» وكمّل من غير رصيد فيديو';
    sw.onclick = () => {
      setMode('stills');
      $('#modeBar').scrollIntoView({ behavior: 'smooth', block: 'center' });
      note('اتحوّلت لـ«صور بس». اكتب وصفك واضغط «اعمل الفيديو».');
    };
    d.appendChild(sw);
  }
  $('#progressCard').appendChild(d);
}
function clearError() { const e = $('#progressCard .err'); if (e) e.remove(); }

/* ---------------------------- generation ----------------------------- */

function seed() { return Math.floor(Math.random() * 2147483646) + 1; }

let trFailedAt = 0;
async function translateSafe(text) {
  if (!hasArabic(text)) return text;
  if (Date.now() - trFailedAt < 60000) return text; // الخدمة المجانية بتسمح بطلب كل 45 ثانية
  try { return await toEnglish(text); }
  catch (e) { trFailedAt = Date.now(); note('مقدرتش أترجم دلوقتي (خدمة الترجمة المجانية بتسمح بطلب كل 45 ثانية) — هبعت الوصف زي ما هو.'); return text; }
}

async function runSingle() {
  const base = $('#prompt').value.trim();
  if (!base) { alertBox('اكتب وصف الأول.'); return; }

  steps(['ترجمة الوصف للإنجليزي', 'إرسال الطلب لموديل LTX-Video', 'الموديل بيولّد الفيديو', 'تجهيز الملف']);
  stepState(0, 'active');
  setBar(0.03);

  const baseEn0 = await translateSafe(base);
  const promptEn = rewritePrompt(baseEn0, null);
  $('#trHint').hidden = false;
  $('#trHint').textContent = 'الوصف اللي اتبعت للموديل: ' + promptEn;
  stepState(0, 'done');

  stepState(1, 'active');
  note('بنبعت الطلب…');
  const t0 = Date.now();
  let blob;
  try {
    blob = await generateClip(promptEn, state.duration, seed(), (m) => note('السيرفر: ' + m));
  } catch (e) {
    stepState(1, 'done'); stepState(2, 'active');
    throw e;
  }
  stepState(1, 'done');
  stepState(2, 'done');
  setBar(0.85);

  stepState(3, 'active');
  const url = URL.createObjectURL(blob);
  showResult(url, blob, 'مشهد واحد · ' + state.duration + 'ث · ' + state.aspect, Date.now() - t0);
  stepState(3, 'done');
  setBar(1);
  note('خلص. الملف ' + (blob.size / 1024 / 1024).toFixed(2) + ' ميجا.');
  const cc = countCalls();
  qAddSplit(0, cc.sec);
}

async function runScenes() {
  const base = $('#prompt').value.trim();
  if (!base && !state.scenes.some(s => s.prompt.trim())) { alertBox('اكتب وصف أساسي أو وصف لكل مشهد.'); return; }

  const [W, H] = outSize(totalDuration() > 45 ? 832 : 1280);
  const n = state.scenes.length;
  const list = ['ترجمة الأوصاف', 'توليد الصور/الفيديوهات (' + n + ' مشهد)', 'كتابة الكلام على الفيديو', 'تجميع الفيديو MP4 على جهازك'];
  steps(list);
  stepState(0, 'active');
  setBar(0.02);

  const work = [];
  let lastStill = null, reuseLeft = 0;

  // ترجمة واحدة للوصف الأساسي، وبعدها ترجمة كل مشهد عنده وصف خاص بس
  const baseEn = base ? await translateSafe(base) : '';

  for (let i = 0; i < n; i++) {
    const s = state.scenes[i];
    let subject = baseEn;
    if (s.prompt && s.prompt.trim()) {
      const own = await translateSafe(s.prompt.trim());
      subject = (baseEn ? baseEn + ', ' : '') + own;
    }
    const camEn = (s.type === 'ai' && CAMERAS[s.camera]) ? CAMERAS[s.camera].en : '';
    work.push({ scene: s, promptEn: rewritePrompt(subject, camEn), still: null, clip: null });
  }
  stepState(0, 'done');
  stepState(1, 'active');

  const totalCalls = countCalls();
  let doneCalls = 0;
  const bump = () => { doneCalls++; setBar(0.05 + 0.6 * (doneCalls / Math.max(1, totalCalls.stills + totalCalls.ai))); };

  try {
    for (let i = 0; i < n; i++) {
      const w = work[i];
      const s = w.scene;
      if (s.type === 'ai') {
        note('مشهد ' + (i + 1) + ' من ' + n + ': بنولّد فيديو AI…');
        w.clip = await generateClip(w.promptEn, s.dur, seed(), (m) => note('مشهد ' + (i + 1) + ': ' + m));
        bump();
      } else {
        if (state.reuse && lastStill && reuseLeft > 0) {
          note('مشهد ' + (i + 1) + ' من ' + n + ': بنعيد استخدام الصورة اللي قبلها بحركة كاميرا تانية…');
          w.still = lastStill;
          reuseLeft--;
        } else {
          note('مشهد ' + (i + 1) + ' من ' + n + ': بنولّد الصورة…');
          w.still = await generateStill(w.promptEn, seed(), (m) => note('مشهد ' + (i + 1) + ': ' + m));
          lastStill = w.still;
          reuseLeft = 2;
          bump();
        }
      }
    }
  } catch (e) {
    renderEstimate();
    const doneCount = work.filter(w => w.still || w.clip).length;
    if (doneCount > 0) {
      state.partialWork = work.filter(w => w.still || w.clip);
      state.partialSize = [W, H];
      offerPartial(doneCount, n);
    }
    throw e;
  }
  stepState(1, 'done');

  const blob = await assembleWork(work, W, H, n + ' مشهد');
  const cc = countCalls();
  qAddSplit(cc.stills, Math.max(0, cc.sec - cc.stills * 3));
  return blob;
}

async function assembleWork(work, W, H, label) {
  stepState(2, 'active');
  note('بنكتب الكلام على الصور…');
  for (let i = 0; i < work.length; i++) {
    const s = work[i].scene;
    if (s.caption && s.caption.trim() && !work[i].captionBlob) {
      work[i].captionBlob = await makeCaptionPng(s.caption.trim(), W, H);
    }
  }
  stepState(2, 'done');

  stepState(3, 'active');
  note('بنركّب الفيديو على جهازك (من غير أي سيرفر)…');
  const scenesForFF = work.map((w) => ({
    type: w.scene.type === 'ai' ? 'ai' : 'image',
    dur: w.scene.dur,
    camera: w.scene.camera,
    stillBlob: w.still,
    clipBlob: w.clip,
    hasCaption: !!w.captionBlob,
    captionBlob: w.captionBlob
  }));

  const total = scenesForFF.reduce((a, s) => a + s.dur, 0) -
    (state.transition === 'none' ? 0 : T_FADE * Math.max(0, scenesForFF.length - 1));

  const blob = await assemble(scenesForFF, {
    W: W, H: H, fps: 24,
    transition: state.transition,
    xfade: XFADE[state.transition] || 'fade'
  }, (p) => { setBar(0.7 + 0.28 * p); note('بنركّب الفيديو… ' + Math.round(p * 100) + '%'); });

  stepState(3, 'done');
  setBar(1);
  const url = URL.createObjectURL(blob);
  showResult(url, blob, label + ' · ' + fmtSec(total) + 'ث · ' + state.aspect, null);
  note('خلص. الملف ' + (blob.size / 1024 / 1024).toFixed(2) + ' ميجا.');
  return blob;
}

function offerPartial(doneCount, n) {
  const old = $('#partialBtn');
  if (old) old.remove();
  const b = document.createElement('button');
  b.id = 'partialBtn';
  b.className = 'primary';
  b.style.marginTop = '12px';
  b.textContent = 'كمّل بالفيديو من اللي اتولّد (' + doneCount + ' من ' + n + ' مشهد)';
  b.onclick = async () => {
    b.disabled = true;
    b.remove();
    clearError();
    try {
      steps(['تجهيز الكلام', 'تجميع الفيديو MP4 على جهازك']);
      stepState(0, 'done');
      await assembleWork(state.partialWork, state.partialSize[0], state.partialSize[1], doneCount + ' مشهد');
    } catch (e) {
      showError(humanError(e));
    }
  };
  $('#progressCard').appendChild(b);
}

function showResult(url, blob, meta, ms) {
  if (state.lastBlobUrl) URL.revokeObjectURL(state.lastBlobUrl);
  state.lastBlobUrl = url;
  state.lastBlob = blob;
  $('#resultCard').hidden = false;
  const v = $('#resultVideo');
  v.src = url;
  v.play().catch(() => {});
  $('#resultMeta').textContent = meta + (ms ? ' · اتولّد في ' + (ms / 1000).toFixed(0) + ' ثانية' : '');
  $('#downloadBtn').href = url;
  $('#resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function alertBox(msg) {
  $('#progressCard').hidden = false;
  showError(msg);
}

/* ------------------------------- events ------------------------------ */

async function onGo() {
  if (state.busy) return;
  state.busy = true;
  $('#goBtn').disabled = true;
  $('#resultCard').hidden = true;
  clearError();
  $('#progressCard').hidden = false;
  $('#steps').innerHTML = '';
  setBar(0);
  note('');

  try {
    if (state.mode === 'single') await runSingle();
    else await runScenes();
  } catch (e) {
    console.error(e);
    showError(humanError(e));
  } finally {
    state.busy = false;
    $('#goBtn').disabled = false;
  }
}

function init() {
  renderChips();
  const tok = lsGet('mc_token');
  if (tok) {
    state.token = tok;
    state.tokenPersist = true;
    const cb = $('#tokPersist');
    if (cb) cb.checked = true;
  }
  renderQuota();

  $('#modeBar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  $('#aspectChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-aspect]');
    if (!b) return;
    state.aspect = b.dataset.aspect;
    renderChips(); renderEstimate();
  });

  $('#qualityChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    state.quality = b.dataset.q;
    renderChips(); renderEstimate();
  });

  $('#durChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dur]');
    if (!b) return;
    const d = Number(b.dataset.dur);
    if (state.mode === 'single') state.duration = d;
    else { state.target = d; rebuildScenes(); renderScenes(); }
    renderChips(); renderEstimate();
  });

  $('#styleChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-style]');
    if (!b) return;
    state.style = b.dataset.style;
    renderChips();
  });

  $('#motionChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-motion]');
    if (!b) return;
    state.motion = b.dataset.motion;
    renderChips();
  });

  $('#sceneList').addEventListener('input', (e) => {
    const card = e.target.closest('.scene');
    if (!card) return;
    const i = Number(card.dataset.i);
    const f = e.target.dataset.f;
    if (!f || !state.scenes[i]) return;
    state.scenes[i][f] = e.target.value;
    if (f === 'type') { renderScenes(); }
    renderEstimate();
  });
  $('#sceneList').addEventListener('change', (e) => {
    const card = e.target.closest('.scene');
    if (!card) return;
    const i = Number(card.dataset.i);
    const f = e.target.dataset.f;
    if (f && state.scenes[i]) { state.scenes[i][f] = e.target.value; renderScenes(); }
  });
  $('#sceneList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      state.scenes.splice(Number(del.dataset.del), 1);
      applyDurations(); renderScenes();
    }
  });
  $('#addScene').addEventListener('click', () => {
    if (state.scenes.length >= 30) return;
    state.scenes.push({ prompt: '', type: 'image', camera: 'zoom_in', caption: '', dur: sceneDuration() });
    applyDurations(); renderScenes();
  });

  $('#goBtn').addEventListener('click', onGo);
  $('#againBtn').addEventListener('click', onGo);

  $('#saveToken').addEventListener('click', () => {
    const v = $('#token').value.trim();
    const persist = !!($('#tokPersist') && $('#tokPersist').checked);
    state.token = v;
    state.tokenPersist = persist && !!v;
    lsSet('mc_token', state.tokenPersist ? v : '');
    $('#token').value = '';
    renderQuota();
    note(v ? (state.tokenPersist ? 'التوكن اتخزن على الجهاز.' : 'التوكن شغال للجلسة دي بس، وبيتشال لما تقفلي الصفحة.') : 'اتمسح.');
  });
  $('#clearToken').addEventListener('click', () => {
    state.token = '';
    state.tokenPersist = false;
    lsSet('mc_token', '');
    const el = $('#token');
    if (el) el.value = '';
    const cb = $('#tokPersist');
    if (cb) cb.checked = false;
    renderQuota();
    note('التوكن اتمسح من الجهاز.');
  });

  const ou = $('#ownerUnlock');
  if (ou) ou.addEventListener('click', function () { tryOwner($('#ownerKey').value); });
  const oo = $('#ownerOff');
  if (oo) oo.addEventListener('click', function () {
    lsSet('so_owner', '0');
    const m = $('#ownerMsg'); if (m) m.textContent = 'وضع المالك اتقفل.';
    renderQuota();
  });

  renderQuota();
  setMode('single');
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildAssemblyArgs, cameraExpr, SIZES };
}
if (typeof window !== 'undefined') {
  window.__mc = { assemble, buildAssemblyArgs, makeCaptionPng, getFFmpeg };
  }
