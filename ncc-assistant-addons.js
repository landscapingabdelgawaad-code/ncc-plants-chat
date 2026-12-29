/* ============================================================
   NCC Plant Assistant — Add-ons pack (v1.0)
   مستوحى من إضافات الريل: Claude-Mem + Headroom + OmniRoute
   ملف واحد، بدون مكتبات، يشتغل في المتصفح (script tag) وفي Node للاختبار.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NCCAddons = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- 1) الذاكرة الدائمة (بديل Claude-Mem) ---------- */
  // بتحفظ ملف العميل: اسمه، مدينته، نباتاته، اهتماماته، آخر أسئلته.
  // بتتبني فوق localStorage، وبتتطبع كسطر واحد يدخل في system prompt كل جلسة.
  const MEM_KEY = 'ncc.plantmemory.v1';
  const MAX_PLANTS = 12, MAX_TOPICS = 8;

  function nowIso() { return new Date().toISOString(); }

  const Memory = {
    _read() {
      try { return JSON.parse(localStorage.getItem(MEM_KEY) || 'null') || { plants: [], topics: [], turns: 0 }; }
      catch (e) { return { plants: [], topics: [], turns: 0 }; }
    },
    _write(m) {
      try { localStorage.setItem(MEM_KEY, JSON.stringify(m)); } catch (e) {}
      return m;
    },
    /** استخراج حقائق من رسالة العميل: اسم نبتة، مدينة، نية */
    observe(text, answer) {
      const m = this._read();
      m.turns = (m.turns || 0) + 1;
      m.lastSeen = nowIso();
      const t = String(text || '');
      const plantWords = ['فيكس','دراسينا','أريكا','اريكا','كونيفر','يوكا','بوتس','زاميا','سنجونيوم','كاردينال','بامبو','نخيل','ورد','ياسمين','جاردينيا','لافندر','ريحان','كاكتوس','صبار','مونستيرا','كلاثيا','فيلودندرون','تيكومة','هبسكس','بيتوسبورم','كروتن','انثوريوم','أجلونيما'];
      plantWords.forEach(w => {
        if (t.includes(w) && !m.plants.some(p => p.name === w)) {
          m.plants.push({ name: w, first: nowIso(), last: nowIso() });
        } else {
          const hit = m.plants.find(p => p.name === w);
          if (hit) hit.last = nowIso();
        }
      });
      const cities = ['القاهرة الجديدة','التجمع','مدينة نصر','المعادي','الشيخ زايد','6 أكتوبر','الجيزة','الهرم','مصر الجديدة','الرحاب','مدينتي','العاصمة الإدارية'];
      cities.forEach(c => { if (t.includes(c)) m.city = c; });
      const topics = [
        [/سعر|بكام|كام|أسعار/, 'السعر'],
        [/ري|مياه|سقاية/, 'الري'],
        [/ضوء|شمس|ظل/, 'الإضاءة'],
        [/سماد|تسميد/, 'التسميد'],
        [/تربة|تربه/, 'التربة'],
        [/أصفر|اصفر|تعبان|مريض|ذبول|يموت|ميت/, 'مشكلة صحية'],
        [/تقليم|قص|تشكيل/, 'التقليم'],
        [/نقل|زراعة|تأسيس|لاندسكيب/, 'التنسيق والتأسيس']
      ];
      topics.forEach(([re, label]) => {
        if (re.test(t) && !m.topics.includes(label)) m.topics.push(label);
      });
      m.plants = m.plants.slice(-MAX_PLANTS);
      m.topics = m.topics.slice(-MAX_TOPICS);
      m.lastQuestion = t.slice(0, 120);
      if (answer) m.lastAnswer = String(answer).slice(0, 200);
      return this._write(m);
    },
    /** السطر اللي يدخل في system prompt — مضغوط، بدون أي تفاصيل زايدة */
    prompt() {
      const m = this._read();
      if (!m.turns) return '';
      const bits = [];
      if (m.plants.length) bits.push('نباتات العميل: ' + m.plants.map(p => p.name).join('، '));
      if (m.city) bits.push('منطقته: ' + m.city);
      if (m.topics.length) bits.push('اهتم قبل كده بـ: ' + m.topics.join('، '));
      if (m.lastQuestion) bits.push('آخر سؤال: ' + m.lastQuestion);
      return bits.length ? ('[ذاكرة العميل] ' + bits.join(' | ') + ' — اكمل من غير ما تسأله تاني عن نفس الحاجات.') : '';
    },
    get() { return this._read(); },
    clear() { try { localStorage.removeItem(MEM_KEY); } catch (e) {} }
  };

  /* ---------- 2) ضغط المحادثة (بديل Headroom) ---------- */
  // بيبعت آخر N رسالة زي ما هي، ويلخّص الأقدم في سطر واحد → توكنز أقل بنفس النتيجة.
  const STOP = new Set(['في','من','على','عن','إلى','الى','مع','ده','دي','هو','هي','كان','كانت','بس','ولا','أو','او','و','ثم','لو','إن','ان','ما','مش','كل','بعد','قبل','عند','عندي','فيه','فيها','ليه','إيه','ايه','هذا','هذه','اللي','التي','الذي']);

  function tokens(text) {
    const s = String(text || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    return s.length;
  }
  function keyTerms(text, n) {
    const freq = new Map();
    String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).forEach(w => {
      if (!w || w.length < 3 || STOP.has(w)) return;
      freq.set(w, (freq.get(w) || 0) + 1);
    });
    return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(e => e[0]);
  }

  const Headroom = {
    /**
     * @param {Array<{role:string,content:string}>} messages
     * @param {{keep?:number, summaryTerms?:number}} opts
     * @returns {{messages:Array, stats:Object}}
     */
    compress(messages, opts) {
      const keep = (opts && opts.keep) || 4;
      const terms = (opts && opts.summaryTerms) || 6;
      const all = Array.isArray(messages) ? messages : [];
      if (all.length <= keep + 1) {
        return { messages: all.slice(), stats: { before: tokens(all.map(m => m.content).join(' ')), after: tokens(all.map(m => m.content).join(' ')), dropped: 0 } };
      }
      const head = all.slice(0, all.length - keep);
      const tail = all.slice(-keep);
      const body = head.map(m => m.content).join(' ');
      const kt = keyTerms(body, terms);
      const asked = head.filter(m => m.role === 'user').length;
      const summary = {
        role: 'system',
        content: '[ملخص المحادثة السابقة] ' + asked + ' أسئلة سابقة' +
          (kt.length ? '، أهم الكلمات: ' + kt.join('، ') : '') +
          (head[head.length - 1] ? ' | آخر جملة قبل المقطع: ' + String(head[head.length - 1].content).slice(0, 90) : '')
      };
      const out = [summary].concat(tail);
      const before = tokens(all.map(m => m.content).join(' '));
      const after = tokens(out.map(m => m.content).join(' '));
      return { messages: out, stats: { before, after, dropped: head.length, savedPct: Math.round((1 - after / before) * 100) } };
    }
  };

  /* ---------- 3) راوتر الموديلات (بديل OmniRoute) ---------- */
  // سلسلة مزوّدين: لو الأول خلص رصيده أو رجّع خطأ، يحوّل للتاني تلقائيًا
  // وبيحفظ عدّاد التوكنز لكل مزوّد عشان ما يتعداش السقف الشهري.
  function Router(providers, opts) {
    this.providers = (providers || []).map(p => Object.assign({ used: 0 }, p));
    this.log = [];
    this.opts = opts || {};
  }
  Router.prototype._alive = function (p) {
    if (p.disabled) return false;
    if (p.monthlyTokenCap && p.used >= p.monthlyTokenCap) return false;
    return true;
  };
  Router.prototype.pick = function () {
    return this.providers.find(p => this._alive(p)) || null;
  };
  Router.prototype.call = async function (payload) {
    const attempts = [];
    let lastErr = null;
    for (const p of this.providers) {
      if (!this._alive(p)) { attempts.push({ provider: p.name, skipped: 'quota' }); continue; }
      try {
        const res = await p.invoke(payload);
        const used = (res && res.tokens) || tokens((payload && payload.messages || []).map(m => m.content).join(' '));
        p.used += used;
        attempts.push({ provider: p.name, ok: true, tokens: used });
        this.log = attempts;
        return { provider: p.name, result: res, attempts };
      } catch (e) {
        lastErr = e;
        attempts.push({ provider: p.name, ok: false, error: String(e && e.message || e) });
        if (e && e.fatal) p.disabled = true;
      }
    }
    this.log = attempts;
    const err = new Error('كل المزوّدين فشلوا أو خلص رصيدهم: ' + attempts.map(a => a.provider).join(', '));
    err.attempts = attempts; err.cause = lastErr;
    throw err;
  };

  return { Memory, Headroom, Router, tokens, keyTerms };
});
