/**
 * Vietnamese typo / accent / telex folding for manage-chat intents.
 * Keeps amounts and unknown tokens intact; rewrites known verbs & wallet phrases.
 */

/** Strip VN diacritics + lowercase + collapse spaces. */
export function foldVn(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

function maxDist(len: number): number {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 7) return 2;
  return 3;
}

/** Best dictionary hit by folded Levenshtein; null if too far. */
export function fuzzyPick(raw: string, dict: string[]): string | null {
  const f = foldVn(raw);
  if (!f) return null;
  let best: string | null = null;
  let bestD = Infinity;
  for (const cand of dict) {
    const cf = foldVn(cand);
    if (f === cf) return cand;
    if (f[0] !== cf[0]) continue;
    const d = levenshtein(f, cf);
    if (d < bestD) {
      bestD = d;
      best = cand;
    }
  }
  if (best == null) return null;
  const allow = Math.min(maxDist(f.length), maxDist(foldVn(best).length));
  return bestD <= allow ? best : null;
}

/** Multi-word phrases rewritten first (longest folded key wins). */
const PHRASE_FIXES: [string, string][] = [
  // wallets / places
  ["tien mat", "tiền mặt"],
  ["tienmat", "tiền mặt"],
  ["ngan hang", "ngân hàng"],
  ["nganhang", "ngân hàng"],
  ["chuyen khoan", "chuyển khoản"],
  ["chuyenkhoan", "chuyển khoản"],
  ["vi dien tu", "ví điện tử"],
  ["vidientu", "ví điện tử"],
  ["vi tra sau", "ví trả sau"],
  ["tra sau", "trả sau"],
  ["vts momo", "vts momo"],
  ["so du", "số dư"],
  ["ngan sach", "ngân sách"],
  ["doi soat", "đối soát"],
  ["tra no", "trả nợ"],
  ["ghi chu", "ghi chú"],
  ["tim ghi chu", "tìm ghi chú"],
  ["danh sach viec", "danh sách việc"],
  ["cap nhat", "cập nhật"],
  ["xac nhan", "xác nhận"],
];

/** Single-token verb / particle fixes (canonical display form). */
const TOKEN_DICT = [
  // actions
  "chuyển", "nạp", "thêm", "cộng", "rút", "chi", "tiêu", "mua",
  "trả", "nợ", "nhắc", "nhớ", "quên", "xóa", "xoá", "sửa", "copy", "clip",
  "todo", "note", "help",
  // particles / connectors
  "từ", "vào", "vô", "sang", "qua", "đến", "tới", "bằng", "dùng", "giúp",
  // wallets short
  "momo", "zalopay", "vts", "cash", "bank", "tm", "ck", "thẻ", "card",
  "tiền", "mặt", "ngân", "hàng", "ví",
];

/** Explicit telex / fat-finger aliases → canonical token. */
const TELEX_ALIASES: Record<string, string> = {
  // chuyển
  chuyen: "chuyển",
  chuyeen: "chuyển",
  chuyền: "chuyển",
  chuỵen: "chuyển",
  chuyeern: "chuyển",
  chyuển: "chuyển",
  chueyn: "chuyển",
  // nạp / thêm / rút
  nap: "nạp",
  năp: "nạp",
  them: "thêm",
  cong: "cộng",
  rut: "rút",
  rụt: "rút",
  // connectors
  tu: "từ",
  vao: "vào",
  vo: "vô",
  bang: "bằng",
  dung: "dùng",
  den: "đến",
  // money words
  tien: "tiền",
  mat: "mặt",
  măt: "mặt",
  mawt: "mặt",
  mawtj: "mặt",
  mawjtj: "mặt", // common telex slip for mặt
  mawjt: "mặt",
  ngan: "ngân",
  hang: "hàng",
  tra: "trả",
  xoa: "xóa",
  nho: "nhớ",
  quen: "quên",
  nhac: "nhắc",
  giup: "giúp",
  // words the fuzzy fixer would otherwise turn into a connector ("dien" → "đến")
  dien: "điện",
  nuoc: "nước",
};

function applyPhraseFixes(original: string): string {
  let out = original;
  const sorted = [...PHRASE_FIXES].sort((a, b) => b[0].length - a[0].length);
  for (const [folded, canon] of sorted) {
    out = replaceFoldedSpan(out, folded, canon);
  }
  return out;
}

/** Replace any substring whose foldVn equals `foldedNeedle` with `canon`. */
function replaceFoldedSpan(text: string, foldedNeedle: string, canon: string): string {
  const words = text.split(/(\s+)/);
  // Sliding window over non-space tokens
  const tokenIdx: number[] = [];
  for (let i = 0; i < words.length; i++) {
    if (!/^\s+$/.test(words[i]) && words[i].length) tokenIdx.push(i);
  }
  const needleTokens = foldedNeedle.split(" ").filter(Boolean);
  if (!needleTokens.length) return text;

  for (let start = 0; start <= tokenIdx.length - needleTokens.length; start++) {
    const idxs = tokenIdx.slice(start, start + needleTokens.length);
    const joined = idxs.map((i) => words[i]).join(" ");
    if (foldVn(joined) === foldedNeedle) {
      words[idxs[0]] = canon;
      for (let k = 1; k < idxs.length; k++) {
        words[idxs[k]] = "";
        // clear space before removed token
        const sp = idxs[k] - 1;
        if (sp >= 0 && /^\s+$/.test(words[sp])) words[sp] = "";
      }
    }
  }
  return words.join("").replace(/\s+/g, " ").trim();
}

function fixToken(tok: string): string {
  // Keep numbers / amounts untouched
  if (/^\d/.test(tok) || /%\d/.test(tok)) return tok;
  const bare = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const lead = tok.slice(0, tok.indexOf(bare));
  const trail = tok.slice(lead.length + bare.length);
  if (!bare) return tok;

  const low = bare.toLowerCase();
  const folded = foldVn(bare);
  // A word typed with diacritics is a real word ("mặt", "cộng", "chuyện"): only listed slips are fixed,
  // plus broken accents on "chuyển".
  if (folded !== low) {
    const slip = TELEX_ALIASES[low]
      ?? (folded === "chuyen" && !/^(?:chuyện|chuyến|chuyên)$/.test(low.normalize("NFC")) ? "chuyển" : undefined);
    return slip ? lead + slip + trail : tok;
  }
  if (TELEX_ALIASES[low]) return lead + TELEX_ALIASES[low] + trail;

  // One letter off in a short word is usually another word ("mai" → "mặt", "nay" → "nạp", "cho" → "chi").
  if (low === "no" || low === "sua") return tok; // "ăn no", "mua sua" (sữa); "tra no" is handled as a phrase
  if (low.length < 5 && !TOKEN_DICT.some((d) => foldVn(d) === low)) return tok;

  const hit = fuzzyPick(bare, TOKEN_DICT);
  if (hit) return lead + hit + trail;
  return tok;
}

/** Spoken money units and their companions (folded), kept as typed after a number. */
const MONEY_WORD = /^(?:trieu|tr|cu|nghin|ngan|canh|k|tram|ruoi|dong|d|vnd|vnd)[.,!]?$/;

/**
 * Normalize manage-chat text: fix phrases, then tokens (verbs, wallets, particles).
 * Amounts like 500k / 1tr are preserved.
 */
export function normalizeManageText(text: string): string {
  let s = text.trim().replace(/\s+/g, " ");
  if (!s) return s;

  // Phrase-level (tiền mặt, ngân hàng, trả nợ, …)
  s = applyPhraseFixes(s);

  // Token-level. Money words after a figure ("2 triệu rưỡi", "50 ngàn", "5 trăm") are amounts,
  // not typos: the fuzzy fixer would turn "triệu" into "tiêu" and "ngàn" into "ngân".
  const parts = s.split(/(\s+)/);
  s = parts
    .map((part, i) => {
      if (/^\s+$/.test(part)) return part;
      const prev = parts.slice(0, i).filter((p) => p.trim()).slice(-2);
      const afterFigure = /\d$/.test(prev[1] ?? "") || (/\d$/.test(prev[0] ?? "") && MONEY_WORD.test(foldVn(prev[1] ?? "")));
      return afterFigure && MONEY_WORD.test(foldVn(part)) ? part : fixToken(part);
    })
    .join("");

  // Second phrase pass after token fixes (e.g. tien + mat → already fixed individually)
  s = applyPhraseFixes(s);

  // Glue: "tiền mặt" may become "tiền" "mặt" already ok; ensure "ngân hàng"
  s = s
    .replace(/\btiền\s+mặt\b/gi, "tiền mặt")
    .replace(/\bngân\s+hàng\b/gi, "ngân hàng")
    .replace(/\bchuyển\s+khoản\b/gi, "chuyển khoản")
    .replace(/\btrả\s+nợ\b/gi, "trả nợ")
    .replace(/\bsố\s+dư\b/gi, "số dư");

  return s.replace(/\s+/g, " ").trim();
}

/** Words that say "a wallet" without saying which one. */
const GENERIC_WALLET = /^(?:vi|the|tien|card|wallet)$/;

/**
 * Does one name contain the other? Whole words only, except that a longer alias may sit inside a word
 * ("bank" in "techcombank"). "ví tiết kiệm" must not match a wallet whose alias is just "ví".
 */
export function walletNameOverlap(a: string, b: string): boolean {
  const [long, short] = a.length >= b.length ? [foldVn(a), foldVn(b)] : [foldVn(b), foldVn(a)];
  if (!short) return false;
  if (long === short) return true;
  if (GENERIC_WALLET.test(short)) return false;
  return ` ${long} `.includes(` ${short} `) || (short.length >= 4 && !short.includes(" ") && long.includes(short));
}

/**
 * Fuzzy-match a wallet hint against names + aliases (diacritics/typos tolerant).
 * Returns best wallet id/name score, or null.
 */
export function fuzzyMatchWalletHint(
  hint: string,
  wallets: { id: number; name: string; aliases: string }[],
): { id: number; name: string; score: number } | null {
  const h = foldVn(hint);
  if (!h) return null;

  type Cand = { id: number; name: string; alias: string };
  const cands: Cand[] = [];
  for (const w of wallets) {
    cands.push({ id: w.id, name: w.name, alias: foldVn(w.name) });
    try {
      const arr = JSON.parse(w.aliases || "[]") as string[];
      for (const a of arr) if (a.trim()) cands.push({ id: w.id, name: w.name, alias: foldVn(a) });
    } catch { /* ignore */ }
  }
  // Longest alias first for includes checks
  cands.sort((a, b) => b.alias.length - a.alias.length);

  // Exact on folded forms first ("momo" is an alias of one wallet and part of another's name), then includes
  const exact = cands.find((c) => c.alias === h);
  if (exact) return { id: exact.id, name: exact.name, score: 0 };
  for (const c of cands) {
    if (walletNameOverlap(h, c.alias)) {
      return { id: c.id, name: c.name, score: 0 };
    }
  }

  // Levenshtein against each alias
  let best: { id: number; name: string; score: number } | null = null;
  for (const c of cands) {
    const d = levenshtein(h, c.alias);
    const allow = Math.min(maxDist(h.length), maxDist(c.alias.length));
    if (d <= allow && (!best || d < best.score)) {
      best = { id: c.id, name: c.name, score: d };
    }
  }
  return best;
}
