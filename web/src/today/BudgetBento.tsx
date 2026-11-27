import { LifeSummary, vnd } from "../life/types";

function daysLeftInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  const today = new Date();
  const day = today.getFullYear() === y && today.getMonth() + 1 === m ? today.getDate() : 1;
  return Math.max(1, last - day + 1);
}

export function BudgetBento({ summary }: { summary: LifeSummary | null }) {
  if (!summary) {
    return (
      <div class="bento-cell">
        <h3>Tài chính hôm nay</h3>
        <div class="muted">Đang tải ngân sách…</div>
      </div>
    );
  }

  const { monthly_budget, month_spent, today_spent, month } = summary;
  const remainingMonth = monthly_budget > 0 ? monthly_budget - month_spent : 0;
  const leftDays = daysLeftInMonth(month);
  const dailyAllow = monthly_budget > 0 ? Math.max(0, remainingMonth) / leftDays : 0;
  const remainToday = monthly_budget > 0 ? dailyAllow - today_spent : 0;
  const budgetPct = monthly_budget > 0 ? Math.min(100, Math.round((month_spent / monthly_budget) * 100)) : 0;
  const over = monthly_budget > 0 && month_spent > monthly_budget;
  const todayOver = monthly_budget > 0 && remainToday < 0;

  return (
    <div class="bento-cell">
      <h3>Tài chính hôm nay</h3>
      {monthly_budget <= 0 ? (
        <>
          <div class="bento-amount">{vnd(today_spent)}</div>
          <div class="bento-sub">Đã chi hôm nay · Chưa đặt ngân sách tháng</div>
        </>
      ) : (
        <>
          <div class={`bento-amount ${todayOver ? "bad" : ""}`}>
            {vnd(Math.max(0, Math.round(remainToday)))}
          </div>
          <div class="bento-sub">
            Còn có thể tiêu hôm nay · Tháng còn {vnd(Math.max(0, remainingMonth))}
            {over ? " (đã vượt hạn)" : ""}
          </div>
          <div class={`progress ${over ? "over" : ""}`} title={`${budgetPct}% ngân sách tháng`}>
            <i style={`width:${budgetPct}%`} />
          </div>
          <div class="bento-sub" style="margin-top:8px">
            Hôm nay đã chi {vnd(today_spent)} · Mức/ngày ~{vnd(Math.round(dailyAllow))}
          </div>
        </>
      )}
    </div>
  );
}
