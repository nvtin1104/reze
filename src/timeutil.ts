// Vietnamese-friendly time parsing for /todo ("mai 9h", "30p nữa", "25/12 14:30", "chiều nay 5h").
// All math is done on "local shifted" seconds so UTC getters read the user's wall clock.

const pad = (n: number) => String(n).padStart(2, "0");

export function fmtLocal(ts: number, offH: number): string {
  const d = new Date((ts + offH * 3600) * 1000);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function fmtLocalFull(ts: number, offH: number): string {
  const d = new Date((ts + offH * 3600) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "2025-12-25 14:30" or "2025-12-25 14:30:10" (local) -> unix seconds */
export function parseLocalFull(s: string, offH: number): number | null {
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) / 1000 - offH * 3600;
}

const clean = (s: string) =>
  s.replace(/\s+/g, " ").replace(/^(?:lúc|vào|nhắc|nhớ|-|,|:)\s+/i, "").replace(/\s+(?:lúc|vào|nhắc|-|,)$/i, "").trim();

export function parseWhen(input: string, nowTs: number, offH: number): { title: string; when: number | null } {
  let s = ` ${input} `;

  // relative: "10s nữa", "30p nữa", "2 giờ sau", "1 ngày nữa"
  const rel = s.match(/(\d+)\s*(giây|giay|sec|s|phút|phut|ph|p|giờ|gio|tiếng|tieng|h|g|ngày|ngay|d)\s+(?:nữa|nua|sau)(?=\s)/i);
  if (rel) {
    const u = rel[2].toLowerCase();
    const mult =
      /^(giây|giay|sec|s)$/.test(u) ? 1
      : /^(phút|phut|ph|p)$/.test(u) ? 60
      : /^(ngày|ngay|d)$/.test(u) ? 86400
      : 3600;
    return { title: clean(s.replace(rel[0], " ")), when: nowTs + Number(rel[1]) * mult };
  }

  const L = nowTs + offH * 3600;
  const base = new Date(L * 1000);
  let y = base.getUTCFullYear();
  let mo = base.getUTCMonth();
  let d = base.getUTCDate();
  let dateGiven = false;
  let yearGiven = false;
  let dayOffset: number | null = null;

  const dm = s.match(/(?:ngày\s*)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/i);
  if (dm) {
    d = +dm[1];
    mo = +dm[2] - 1;
    if (dm[3]) {
      y = +dm[3] < 100 ? 2000 + +dm[3] : +dm[3];
      yearGiven = true;
    }
    dateGiven = true;
    s = s.replace(dm[0], " ");
  } else {
    const rules: [RegExp, number][] = [
      [/\s(?:ngày\s+kia|ngày\s+mốt|mốt)(?=\s)/i, 2],
      [/\s(?:ngày\s+mai|mai)(?=\s)/i, 1],
      [/\s(?:hôm\s+nay|nay)(?=\s)/i, 0],
    ];
    for (const [re, off] of rules) {
      const m = s.match(re);
      if (m) {
        dayOffset = off;
        s = s.replace(m[0], " ");
        break;
      }
    }
  }

  let hh: number | null = null;
  let mi = 0;
  const tm = s.match(/(?<=\s)(?:lúc\s+)?(\d{1,2})(?::(\d{2})|\s?(?:h|giờ|g)(\d{1,2})?)(?=\s)/i);
  if (tm) {
    hh = +tm[1];
    mi = +(tm[2] ?? tm[3] ?? 0);
    s = s.replace(tm[0], " ");
    const per = s.match(/(?<=\s)(sáng|chiều|tối|đêm)(?=\s)/i);
    if (per) {
      if (/chiều|tối/i.test(per[1]) && hh < 12) hh += 12;
      s = s.replace(per[0], " ");
    }
  }
  if (hh !== null && (hh > 23 || mi > 59)) return { title: clean(input), when: null };
  if (hh === null && !dateGiven && dayOffset === null) return { title: clean(input), when: null };

  if (dayOffset !== null) {
    const t = new Date(Date.UTC(y, mo, d + dayOffset));
    y = t.getUTCFullYear(); mo = t.getUTCMonth(); d = t.getUTCDate();
  }
  if (hh === null) { hh = 8; mi = 0; }
  let local = Date.UTC(y, mo, d, hh, mi) / 1000;
  if (local <= L) {
    if (dayOffset === null && !dateGiven) local += 86400; // time only, already passed -> tomorrow
    else if (dateGiven && !yearGiven) local = Date.UTC(y + 1, mo, d, hh, mi) / 1000;
  }
  return { title: clean(s), when: local - offH * 3600 };
}

/** Does the text look like it carries a time expression the regex missed? (gate for the AI fallback) */
export const looksTimey = (s: string) =>
  /(mai|nay|chiều|sáng|tối|tuần|thứ|giờ|phút|giây|tháng|\d+\s?(?:s|p|h)\b|\d{1,2}[h:])/i.test(s);

// ---------- repeat schedules (mirror of ailan-core reminder.rs::next_occurrence; all in unix seconds) ----------
const DAY = 86400;
/** 0 = Monday … 6 = Sunday, in the owner's local time. */
const weekday = (ts: number, offH: number) => (new Date((ts + offH * 3600) * 1000).getUTCDay() + 6) % 7;

export function nextOccurrence(due: number, repeat: string, now: number, offH: number): number | null {
  if (repeat === "daily") {
    let n = due;
    while (n <= now) n += DAY;
    return n;
  }
  if (repeat === "weekdays") {
    const skip = (n: number) => { const w = weekday(n, offH); return w === 5 ? n + 2 * DAY : w === 6 ? n + DAY : n; };
    let n = due;
    while (n <= now) n = skip(n + DAY);
    return skip(n);
  }
  const m = repeat.match(/^weekly:(\d+)$/);
  if (m && Number(m[1]) > 0) {
    const mask = Number(m[1]);
    let n = due;
    for (let i = 0; i < 366; i++) {
      n += DAY;
      if (n > now && mask & (1 << weekday(n, offH))) return n;
    }
  }
  return null;
}
