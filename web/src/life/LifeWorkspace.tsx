import { useEffect, useState } from "preact/hooks";
import { api, token } from "../api";
import { Icon, IconName, Logo } from "../Icon";
import { ExpenseModal } from "./ExpenseModal";
import { ExpensesView } from "./ExpensesView";
import { OverviewView } from "./OverviewView";
import { StatsView } from "./StatsView";
import { curMonth, DashboardData, Expense } from "./types";
import { WalletsView } from "./WalletsView";

type LifeTab = "overview" | "expenses" | "wallets" | "stats";

const NAV: { id: LifeTab; label: string; icon: IconName }[] = [
  { id: "overview", label: "Tổng quan", icon: "board" },
  { id: "expenses", label: "Sổ chi tiêu", icon: "note" },
  { id: "wallets", label: "Ví tiền", icon: "wallet" },
  { id: "stats", label: "Thống kê", icon: "sparkle" },
];

const cache = new Map<string, DashboardData>();

export default function LifeWorkspace({
  sub,
  onSub,
  onBack,
}: {
  sub?: string;
  onSub: (s: LifeTab) => void;
  onBack: () => void;
}) {
  const tab: LifeTab = sub === "expenses" || sub === "wallets" || sub === "stats" ? sub : "overview";
  const [month, setMonth] = useState(curMonth());
  const [data, setData] = useState<DashboardData | null>(() => cache.get(month) ?? null);
  const [loading, setLoading] = useState(!cache.has(month));
  const [err, setErr] = useState("");
  const [modal, setModal] = useState<{ open: boolean; editing: Expense | null }>({ open: false, editing: null });

  const load = async (force = false) => {
    if (!force && cache.has(month)) setData(cache.get(month)!);
    setLoading(!cache.has(month));
    setErr("");
    try {
      const res = await api<DashboardData>(`/api/life/dashboard?month=${month}`);
      cache.set(month, res);
      setData(res);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [month]);

  const downloadCsv = async (table: "expenses" | "transfers") => {
    const res = await fetch(`/api/life/export?table=${table}&month=${month}`, {
      headers: { authorization: `Bearer ${token.get()}` },
    });
    if (!res.ok) { setErr("Không xuất được CSV"); return; }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ailan-${table}-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const title = NAV.find((n) => n.id === tab)?.label ?? "Chi tiêu";

  return (
    <div class="life-ws shell">
      {/* Dedicated Finance Sidebar using Ailan's exact .sidenav style */}
      <aside class="sidenav hidden md:flex" aria-label="Điều hướng chi tiêu">
        <div class="sidenav-head">
          <div class="brand" onClick={() => onSub("overview")} title="Ailan Chi Tiêu">
            <Logo size={34} />
            <span class="name">Chi Tiêu</span>
          </div>
          <button type="button" class="icon ghost collapse-btn" onClick={onBack} title="Quay lại Ailan" aria-label="Quay lại Ailan">
            <Icon name="back" size={18} />
          </button>
        </div>

        <div class="mb-2 px-1">
          <label class="text-xs">Tháng xem</label>
          <input type="month" value={month} onInput={(e) => setMonth((e.target as HTMLInputElement).value)} />
        </div>

        <nav class="sidenav-list">
          {NAV.map((n) => (
            <a
              key={n.id}
              href={`#life/${n.id}`}
              class={tab === n.id ? "on" : ""}
              onClick={(e) => { e.preventDefault(); onSub(n.id); }}
            >
              <Icon name={n.icon} size={19} /><span class="lbl">{n.label}</span>
            </a>
          ))}
        </nav>

        <div class="mt-auto space-y-1.5 border-t border-dashed border-[var(--line)] pt-2.5">
          <button type="button" class="primary w-full" style="padding:6px 10px;font-size:12.5px" onClick={() => setModal({ open: true, editing: null })}>
            <Icon name="plus" size={14} /> Ghi thu / chi
          </button>
          <div class="grid grid-cols-2 gap-1.5">
            <button type="button" class="w-full" style="padding:5px 8px;font-size:11.5px" onClick={() => downloadCsv(tab === "wallets" ? "transfers" : "expenses")}>
              <Icon name="download" size={13} /> Xuất CSV
            </button>
            <button type="button" class="ghost w-full" style="color:var(--muted);padding:5px 8px;font-size:11.5px" onClick={onBack}>
              <Icon name="back" size={13} /> Quay lại
            </button>
          </div>
        </div>
      </aside>

      {/* Full-width Main Column */}
      <div class="flex min-w-0 flex-1 flex-col md:ml-[var(--nav-w)]">
        {/* Mobile Topbar */}
        <header class="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--card)] px-3 py-2 md:hidden">
          <button type="button" class="icon ghost" onClick={onBack} aria-label="Quay lại Ailan">
            <Icon name="back" size={20} />
          </button>
          <input type="month" value={month} style="width:140px;padding:5px 8px" onInput={(e) => setMonth((e.target as HTMLInputElement).value)} />
          <button type="button" class="primary" style="padding:6px 10px;font-size:12.5px" onClick={() => setModal({ open: true, editing: null })}>
            <Icon name="plus" size={13} /> Thu / Chi
          </button>
        </header>

        {/* Full-Width Content (no max-w constraint) */}
        <main class="w-full flex-1 px-3 py-4 pb-20 md:px-5 md:py-4 md:pb-8">
          <div class="page-head">
            <div>
              <span class="tag" style="margin-bottom:2px">Không gian tài chính · Tháng {month}</span>
              <h2>{title}</h2>
            </div>
            <button type="button" style="padding:6px 10px;font-size:12.5px" onClick={() => load(true)}>
              <Icon name="reset" size={14} /> Làm mới
            </button>
            <button type="button" class="primary hidden md:inline-flex" style="padding:6px 12px;font-size:12.5px" onClick={() => setModal({ open: true, editing: null })}>
              <Icon name="plus" size={14} /> Ghi thu / chi
            </button>
          </div>

          {err && <div class="err">{err}</div>}

          {loading && !data ? (
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[1, 2, 3, 4].map((i) => <div key={i} class="life-card h-28 animate-pulse" />)}
            </div>
          ) : data ? (
            <>
              {tab === "overview" && (
                <OverviewView
                  data={data}
                  onEdit={(e) => setModal({ open: true, editing: e })}
                  onGoExpenses={() => onSub("expenses")}
                  onRefresh={() => load(true)}
                />
              )}
              {tab === "expenses" && (
                <ExpensesView
                  data={data}
                  onEdit={(e) => setModal({ open: true, editing: e })}
                  onRefresh={() => load(true)}
                  onExport={() => downloadCsv("expenses")}
                />
              )}
              {tab === "wallets" && (
                <WalletsView
                  data={data}
                  onRefresh={() => load(true)}
                  onExportTransfers={() => downloadCsv("transfers")}
                />
              )}
              {tab === "stats" && <StatsView data={data} />}
            </>
          ) : null}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <nav class="fixed inset-x-0 bottom-0 z-30 flex border-t border-[var(--line)] bg-[var(--card)] md:hidden">
        {NAV.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => onSub(n.id)}
            class="ghost flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[11px]"
            style={tab === n.id ? "color:var(--accent-hi)" : "color:var(--muted)"}
          >
            <Icon name={n.icon} size={18} />
            <span>{n.label}</span>
          </button>
        ))}
      </nav>

      {modal.open && data && (
        <ExpenseModal
          initial={modal.editing}
          categories={data.meta.categories}
          wallets={data.summary.wallets}
          onClose={() => setModal({ open: false, editing: null })}
          onSaved={() => load(true)}
        />
      )}
    </div>
  );
}
