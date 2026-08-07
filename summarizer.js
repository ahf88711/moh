/**
 * Arabic Extractive Summarizer
 * -----------------------------
 * Pipeline (math-first, no generation / no hallucination):
 *  1) Normalize Arabic orthography
 *  2) Split into candidate sentences
 *  3) Tokenize + build TF-IDF vectors
 *  4) Build sentence similarity graph (cosine)
 *  5) TextRank (power iteration of row-stochastic matrix)
 *  6) Feature boosts: numbers, dates, money, names, position, length
 *  7) MMR selection for non-redundant coverage
 *  8) Return selected original sentences as bullet points
 */

(function (global) {
  "use strict";

  const ARABIC_STOPWORDS = new Set([
    "في", "من", "على", "إلى", "الى", "عن", "مع", "هذا", "هذه", "ذلك", "تلك",
    "التي", "الذي", "الذين", "اللذين", "اللتين", "ما", "لا", "لم", "لن", "قد",
    "كان", "كانت", "يكون", "تكون", "إن", "ان", "أن", "ان", "أو", "او", "ثم",
    "بعد", "قبل", "حتى", "بين", "كل", "بعض", "أي", "اي", "هو", "هي", "هم",
    "هن", "أنا", "انا", "نحن", "أنت", "انت", "أنتم", "انتم", "هناك", "هنا",
    "أيضا", "ايضا", "كذلك", "غير", "فقط", "جدا", "أكثر", "اكثر", "أقل", "اقل",
    "خلال", "عند", "عندما", "حيث", "إذا", "اذا", "لو", "لأن", "لان", "بسبب",
    "حول", "ضد", "نحو", "فوق", "تحت", "أمام", "امام", "خلف", "الآن", "الان",
    "اليوم", "أمس", "امس", "غدا", "غداً", "و", "ف", "ب", "ك", "ل", "ال",
    "يا", "لقد", "سوف", "س", "إنما", "انما", "أما", "اما", "لكن", "بل",
    "ولا", "وما", "وفي", "ومن", "وعن", "وهو", "وهي", "وقد", "كما", "به",
    "بها", "بهم", "فيه", "فيها", "عليه", "عليها", "له", "لها", "لهم",
    "ذلك", "هؤلاء", "أولئك", "اولا", "أولا", "أيضاً", "جداً", "مثل", "دون",
    "سواء", "عبر", "ضمن", "لدي", "لدى", "منذ", "ريثما", "بينما", "أثناء",
    "اثناء", "لكي", "لكيلا", "إلا", "الا", "إذ", "اذ", "إذن", "اذاً", "إذن",
  ]);

  const MONEY_RE =
    /(?:\d[\d,]*(?:\.\d+)?\s*(?:ريال|ريالاً|ريالا|ر\.?س|SAR|USD|\$|\$|يورو|دولار|درهم|دينار|جنيه)|(?:ريال|ريالاً|ريالا|دولار|يورو|درهم|دينار)\s*\d[\d,]*(?:\.\d+)?)/giu;

  const DATE_RE =
    /(?:\d{1,2}[\/\-.\s]\d{1,2}[\/\-.\s]\d{2,4}|\d{4}[\/\-.\s]\d{1,2}[\/\-.\s]\d{1,2}|(?:يوم\s+)?(?:الأحد|الإثنين|الاثنين|الثلاثاء|الأربعاء|الخميس|الجمعة|السبت)|(?:يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)|(?:محرم|صفر|ربيع\s*الأول|ربيع\s*الآخر|جمادى\s*الأولى|جمادى\s*الآخرة|رجب|شعبان|رمضان|شوال|ذو\s*القعدة|ذو\s*الحجة))/giu;

  const NUMBER_RE = /(?:\d[\d,]*(?:\.\d+)?%?|[٠-٩]+(?:[٫,]\d+)?%?)/gu;

  const NAME_HINT_RE =
    /(?:السيد|الأستاذ|الاستاذ|الدكتور|د\.|م\.|أ\.|المهندس|الشيخ|الأستاذة|الاستاذه|السيدة)\s+[\u0600-\u06FF]{2,}|(?:الأستاذ|الاستاذ|الدكتور|المهندس)\s+[\u0600-\u06FF]{2,}/gu;

  const LENGTH_RATIO = {
    short: 0.18,
    medium: 0.32,
    detailed: 0.48,
  };

  const LENGTH_BOUNDS = {
    short: { min: 2, max: 4 },
    medium: { min: 3, max: 7 },
    detailed: { min: 5, max: 12 },
  };

  function normalizeArabic(text) {
    return String(text || "")
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // tashkeel + tatweel
      .replace(/[إأآا]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[ـ]/g, "")
      .replace(/[^\S\n]+/g, " ")
      .trim();
  }

  function splitSentences(text) {
    const cleaned = String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!cleaned) return [];

    // Prefer paragraph / line boundaries, then punctuation
    const rough = cleaned
      .split(/(?<=[\.\!\?\u061F\u06D4\u2026])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const sentences = [];
    for (const part of rough) {
      // Further split very long chunks on Arabic/English connectors if needed
      if (part.length > 280 && /[،,;؛]/.test(part)) {
        const pieces = part.split(/(?<=[،,;؛])\s+/).map((s) => s.trim()).filter(Boolean);
        let buf = "";
        for (const p of pieces) {
          if (!buf) {
            buf = p;
            continue;
          }
          if ((buf + " " + p).length < 180) {
            buf += " " + p;
          } else {
            sentences.push(buf);
            buf = p;
          }
        }
        if (buf) sentences.push(buf);
      } else {
        sentences.push(part);
      }
    }

    // Drop ultra-short noise
    return sentences.filter((s) => s.replace(/\s+/g, "").length >= 8);
  }

  function tokenize(sentence) {
    const norm = normalizeArabic(sentence).toLowerCase();
    const tokens = norm.match(/[\u0600-\u06FFa-z0-9٠-٩]+/giu) || [];
    return tokens.filter((t) => t.length > 1 && !ARABIC_STOPWORDS.has(t));
  }

  function buildTfIdf(docsTokens) {
    const n = docsTokens.length;
    const df = new Map();

    for (const tokens of docsTokens) {
      const seen = new Set(tokens);
      for (const t of seen) df.set(t, (df.get(t) || 0) + 1);
    }

    const idf = new Map();
    for (const [term, freq] of df.entries()) {
      // Smooth IDF: log((N+1)/(df+1)) + 1
      idf.set(term, Math.log((n + 1) / (freq + 1)) + 1);
    }

    const vectors = docsTokens.map((tokens) => {
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      const maxTf = Math.max(1, ...tf.values());
      const vec = new Map();
      let normSq = 0;
      for (const [term, count] of tf.entries()) {
        // Augmented TF * IDF
        const val = (0.5 + 0.5 * (count / maxTf)) * (idf.get(term) || 0);
        if (val > 0) {
          vec.set(term, val);
          normSq += val * val;
        }
      }
      return { vec, norm: Math.sqrt(normSq) || 1 };
    });

    return vectors;
  }

  function cosine(a, b) {
    if (!a.norm || !b.norm) return 0;
    let dot = 0;
    // Iterate smaller map
    const [small, large] = a.vec.size <= b.vec.size ? [a, b] : [b, a];
    for (const [term, val] of small.vec.entries()) {
      const other = large.vec.get(term);
      if (other) dot += val * other;
    }
    return dot / (a.norm * b.norm);
  }

  /**
   * TextRank via power iteration on a symmetric similarity graph.
   * score_{k+1} = d * M * score_k + (1-d)/n
   */
  function textRank(vectors, { damping = 0.85, iters = 40, eps = 1e-6 } = {}) {
    const n = vectors.length;
    if (n === 0) return [];
    if (n === 1) return [1];

    // Similarity matrix (thresholded)
    const sim = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const c = cosine(vectors[i], vectors[j]);
        const w = c > 0.05 ? c : 0;
        sim[i][j] = w;
        sim[j][i] = w;
      }
    }

    // Row-normalize to stochastic matrix
    const outDeg = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += sim[i][j];
      outDeg[i] = s;
    }

    let score = new Float64Array(n).fill(1 / n);
    const teleport = (1 - damping) / n;

    for (let k = 0; k < iters; k++) {
      const next = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j < n; j++) {
          if (outDeg[j] > 0 && sim[j][i] > 0) {
            sum += (sim[j][i] / outDeg[j]) * score[j];
          }
        }
        // dangling nodes redistribute uniformly
        let dangling = 0;
        for (let j = 0; j < n; j++) {
          if (outDeg[j] === 0) dangling += score[j];
        }
        next[i] = teleport + damping * (sum + dangling / n);
      }

      let delta = 0;
      for (let i = 0; i < n; i++) delta += Math.abs(next[i] - score[i]);
      score = next;
      if (delta < eps) break;
    }

    // Normalize to [0,1]
    let max = 0;
    for (let i = 0; i < n; i++) if (score[i] > max) max = score[i];
    if (max <= 0) return Array.from(score);
    return Array.from(score, (s) => s / max);
  }

  function countMatches(text, re) {
    const m = text.match(re);
    return m ? m.length : 0;
  }

  function entityBoost(sentence) {
    const money = countMatches(sentence, MONEY_RE);
    const dates = countMatches(sentence, DATE_RE);
    const numbers = countMatches(sentence, NUMBER_RE);
    const names = countMatches(sentence, NAME_HINT_RE);

    // Also boost capitalized Latin names and Arabic multi-word person-like tokens
    const latinNames = (sentence.match(/\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/g) || []).length;

    // Soft saturation so one dense number line doesn't dominate
    const soft = (x, cap) => 1 - Math.exp(-x / cap);

    return (
      0.35 * soft(money, 1.2) +
      0.25 * soft(dates, 1.5) +
      0.20 * soft(numbers, 3) +
      0.15 * soft(names + latinNames, 1.5)
    );
  }

  function positionBoost(index, n) {
    if (n <= 1) return 1;
    // Emphasize lead + slight end emphasis (news/inverted pyramid + closing call-to-action)
    const pos = index / (n - 1);
    const lead = Math.exp(-3.2 * pos); // high at start
    const tail = Math.exp(-4.5 * (1 - pos)); // mild at end
    return 0.55 * lead + 0.15 * tail + 0.30; // floor 0.30
  }

  function lengthPenalty(tokenCount) {
    // Prefer informative mid-length sentences
    if (tokenCount < 4) return 0.55;
    if (tokenCount > 45) return 0.7;
    // Gaussian-like peak around 12-18 tokens
    const mu = 14;
    const sigma = 9;
    const g = Math.exp(-Math.pow(tokenCount - mu, 2) / (2 * sigma * sigma));
    return 0.65 + 0.35 * g;
  }

  function targetCount(nSentences, lengthKey) {
    const ratio = LENGTH_RATIO[lengthKey] || LENGTH_RATIO.medium;
    const bounds = LENGTH_BOUNDS[lengthKey] || LENGTH_BOUNDS.medium;
    let k = Math.round(nSentences * ratio);
    k = Math.max(bounds.min, Math.min(bounds.max, k));
    k = Math.max(1, Math.min(nSentences, k));
    return k;
  }

  /**
   * Maximal Marginal Relevance:
   * argmax_i [ λ * relevance_i - (1-λ) * max_sim(i, selected) ]
   */
  function mmrSelect(scores, vectors, k, lambda = 0.72) {
    const n = scores.length;
    const selected = [];
    const remaining = new Set(Array.from({ length: n }, (_, i) => i));

    while (selected.length < k && remaining.size > 0) {
      let best = -1;
      let bestVal = -Infinity;

      for (const i of remaining) {
        let maxSim = 0;
        for (const j of selected) {
          const s = cosine(vectors[i], vectors[j]);
          if (s > maxSim) maxSim = s;
        }
        const val = lambda * scores[i] - (1 - lambda) * maxSim;
        // Tie-break: earlier original order
        if (val > bestVal + 1e-12 || (Math.abs(val - bestVal) <= 1e-12 && (best === -1 || i < best))) {
          bestVal = val;
          best = i;
        }
      }

      if (best === -1) break;
      selected.push(best);
      remaining.delete(best);
    }

    return selected;
  }

  function polishBullet(sentence) {
    let s = sentence.replace(/\s+/g, " ").trim();
    // Strip trailing separators that look incomplete after splitting
    s = s.replace(/[،,;؛:\-–—]+\s*$/u, "").trim();
    // Ensure terminal punctuation for readability (doesn't invent content)
    if (!/[.!?…\u061F\u06D4]$/u.test(s)) {
      s += ".";
    }
    return s;
  }

  function summarize(text, lengthKey = "medium") {
    const raw = String(text || "").trim();
    if (!raw) {
      return { bullets: [], meta: { reason: "empty" } };
    }

    const sentences = splitSentences(raw);
    if (sentences.length === 0) {
      return { bullets: [], meta: { reason: "no_sentences" } };
    }

    // Very short input: return cleaned lines as-is (still extractive)
    if (sentences.length === 1) {
      return {
        bullets: [polishBullet(sentences[0])],
        meta: { sentences: 1, selected: 1, length: lengthKey },
      };
    }

    const docsTokens = sentences.map(tokenize);
    const vectors = buildTfIdf(docsTokens);
    const rankScores = textRank(vectors);

    // Centroid of the document for coverage signal
    const centroid = { vec: new Map(), norm: 0 };
    {
      const acc = new Map();
      for (const v of vectors) {
        for (const [t, val] of v.vec.entries()) acc.set(t, (acc.get(t) || 0) + val);
      }
      let normSq = 0;
      for (const [t, val] of acc.entries()) {
        const avg = val / vectors.length;
        centroid.vec.set(t, avg);
        normSq += avg * avg;
      }
      centroid.norm = Math.sqrt(normSq) || 1;
    }

    const finalScores = sentences.map((sent, i) => {
      const tokens = docsTokens[i];
      const tr = rankScores[i] || 0;
      const cov = cosine(vectors[i], centroid);
      const ent = entityBoost(sent);
      const pos = positionBoost(i, sentences.length);
      const len = lengthPenalty(tokens.length);

      // Weighted linear combination (normalized-ish components)
      const score =
        0.42 * tr +
        0.22 * cov +
        0.20 * ent +
        0.10 * pos +
        0.06 * len;

      return score * (tokens.length === 0 ? 0.25 : 1);
    });

    // Normalize final scores
    const maxScore = Math.max(...finalScores, 1e-9);
    const normScores = finalScores.map((s) => s / maxScore);

    const k = targetCount(sentences.length, lengthKey);
    const picked = mmrSelect(normScores, vectors, k, 0.72);

    // Restore original document order for readable narrative flow
    picked.sort((a, b) => a - b);

    const bullets = picked.map((i) => polishBullet(sentences[i]));

    return {
      bullets,
      meta: {
        sentences: sentences.length,
        selected: bullets.length,
        length: lengthKey,
      },
    };
  }

  global.ArabicSummarizer = {
    summarize,
    normalizeArabic,
    splitSentences,
  };
})(typeof window !== "undefined" ? window : globalThis);
