import { useEffect, useRef, useState } from "preact/hooks";
import { api, token } from "../api";
import { Icon, IconName, Logo } from "../Icon";
import { LoadError } from "../toast";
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
  const shown = useRef(month);
  const [loading, setLoading] = useState(!cache.has(month));
  const [err, setErr] = useState("");
  const [modal, setModal] = useState<{ open: boolean; editing: Expense | null }>({ open: false, editing: null });

  const load = async (force = false) => {
    // Never leave last month's numbers under the new month's title.
    shown.current = month;
    if (!force) setData(cache.get(month) ?? null);
    setLoading(!cache.has(month));
    setErr("");
    try {
      const res = await api<DashboardData>(`/api/life/dashboard?month=${month}`);
      cache.set(month, res);
      if (shown.current === month) setData(res);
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
    a.download = `reze-${table}-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const title = NAV.find((n) => n.id === tab)?.label ?? "Chi tiêu";

  return (
    <div class="life-ws shell">
      {/* Dedicated Finance Sidebar using Reze's exact .sidenav style */}
      <aside class="sidenav hidden md:flex" aria-label="Điều hướng chi tiêu">
        <div class="sidenav-head">
          <div class="brand" onClick={() => onSub("overview")} title="Reze Chi Tiêu">
            <Logo size={22} />
            <span class="name">Chi Tiêu</span>
          </div>
          <button type="button" class="icon ghost collapse-btn" onClick={onBack} title="Quay lại Reze" aria-label="Quay lại Reze">
            <Icon name="back" size={15} />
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
              <Icon name={n.icon} size={15} /><span class="lbl">{n.label}</span>
            </a>
          ))}
        </nav>

        <div class="mt-auto space-y-1.5 border-t border-[var(--line)] pt-2">
          <button type="button" class="primary w-full" onClick={() => setModal({ open: true, editing: null })}>
            <Icon name="plus" size={14} /> Ghi thu / chi
          </button>
          <div class="grid grid-cols-2 gap-1.5">
            <button type="button" class="w-full" onClick={() => downloadCsv(tab === "wallets" ? "transfers" : "expenses")}>
              <Icon name="download" size={13} /> Xuất CSV
            </button>
            <button type="button" class="ghost w-full" onClick={onBack}>
              <Icon name="back" size={13} /> Quay lại
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column (grid column 2 inside .shell - no duplicate margin-left) */}
      <div class="main-col overflow-y-auto">
        {/* Mobile Topbar */}
        <header class="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 md:hidden">
          <button type="button" class="icon ghost" onClick={onBack} aria-label="Quay lại Reze">
            <Icon name="back" size={17} />
          </button>
          <input type="month" value={month} style="width:136px;padding:4px 8px" onInput={(e) => setMonth((e.target as HTMLInputElement).value)} />
          <button type="button" class="primary" onClick={() => setModal({ open: true, editing: null })}>
            <Icon name="plus" size={13} /> Thu / Chi
          </button>
        </header>

        <main class="w-full flex-1 px-3 py-3 pb-20 md:px-6 md:py-4 md:pb-8">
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

          {err && <LoadError text={err} onRetry={() => load(true)} />}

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
              {tab === "stats" && <StatsView data={data} onRefresh={() => load(true)} />}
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
          defaultWalletId={data.meta.default_wallet_id}
          onClose={() => setModal({ open: false, editing: null })}
          onSaved={() => load(true)}
        />
      )}
    </div>
  );
}
