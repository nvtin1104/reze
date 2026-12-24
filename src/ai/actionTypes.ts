// What the assistant can do for the owner, and what comes back.

import { fmtVnd } from "../life/types";

export type BotAction =
  | {
      type: "expense.create";
      amount: number;
      description?: string;
      category?: string;
      wallet?: string;
      date?: string;
      merchant?: string;
      note?: string;
    }
  | { type: "expense.delete"; id?: number; code?: string; query?: string; was?: number; confirmed?: boolean }
  | {
      type: "expense.update";
      id?: number;
      code?: string;
      query?: string;
      /** Amount the expense has now, to tell two similar ones apart. */
      was?: number;
      amount?: number;
      description?: string;
      category?: string;
      wallet?: string;
      note?: string;
    }
  | { type: "wallet.topup"; amount: number; wallet?: string; note?: string; date?: string }
  | { type: "wallet.withdraw"; amount: number; wallet?: string; note?: string; date?: string }
  | { type: "wallet.transfer"; amount: number; from?: string; to?: string; note?: string; date?: string }
  | { type: "wallet.pay_debt"; amount: number; from?: string; to?: string; note?: string; date?: string }
  | { type: "wallet.reconcile"; amount: number; wallet?: string }
  | { type: "wallet.create"; name: string; is_debt?: boolean }
  | { type: "wallet.delete"; wallet?: string; confirmed?: boolean }
  | { type: "budget.set"; amount: number }
  | { type: "life.summary" }
  | {
      type: "todo.create";
      title: string;
      body?: string;
      when?: string | null;
      priority?: number;
    }
  | { type: "todo.done"; id?: number; query?: string }
  | { type: "todo.delete"; id?: number; query?: string }
  | { type: "todo.list"; filter?: "open" | "done" | "today" | "all" }
  | { type: "note.create"; text: string }
  | { type: "note.update"; id?: number; query?: string; text?: string; title?: string }
  | { type: "note.delete"; id?: number; query?: string }
  | { type: "note.search"; query: string }
  | { type: "memory.add"; text: string }
  | { type: "memory.forget"; query?: string; id?: number }
  | { type: "clip.add"; text: string }
  | { type: "confirm.execute" }
  | { type: "confirm.cancel" };

export type ActionOutcome = {
  status: "ok" | "need_info" | "need_confirm" | "cancelled" | "error";
  fact: string;
};

export type ManageResult = {
  outcomes: ActionOutcome[];
  facts: string;
  /** Show Telegram inline Xác nhận / Hủy buttons. */
  needConfirm?: boolean;
  /** Set when a piece is missing: context for asking only that piece (`facts` is the plain question). */
  missing?: string;
  /** Only lookups ran (balance, lists, search): the facts are the answer and must be told in full. */
  readonly?: boolean;
};

export const READONLY_TYPES = new Set<BotAction["type"]>([
  "life.summary",
  "todo.list",
  "note.search",
  "confirm.execute",
  "confirm.cancel",
]);

export function isMutatingAction(a: BotAction): boolean {
  return !READONLY_TYPES.has(a.type);
}

/** Human-readable preview before confirm. */
export function previewActions(actions: BotAction[]): string {
  const lines = actions.map((a) => {
    switch (a.type) {
      case "wallet.topup":
        return `Nạp ${fmtVnd(a.amount)} vào ${a.wallet || "ví mặc định"}`;
      case "wallet.withdraw":
        return `Rút ${fmtVnd(a.amount)} từ ${a.wallet || "ví mặc định"}`;
      case "wallet.transfer":
        return `Chuyển ${fmtVnd(a.amount)} từ ${a.from || "?"} sang ${a.to || "?"}`;
      case "wallet.pay_debt":
        return `Trả nợ ${fmtVnd(a.amount)} từ ${a.from || "tiền mặt"} vào ${a.to || "VTS"}`;
      case "wallet.reconcile":
        return `Đối soát ${a.wallet || "ví"} → ${fmtVnd(a.amount)}`;
      case "wallet.create":
        return `Tạo ví ${a.name}${a.is_debt ? " (ví nợ)" : ""}`;
      case "wallet.delete":
        return `Xóa ví ${a.wallet || "?"}`;
      case "expense.create":
        return `Ghi chi ${fmtVnd(a.amount)} — ${a.description || a.category || "chi tiêu"}`
          + (a.wallet ? ` (${a.wallet})` : "");
      case "expense.delete":
        return `Xóa khoản chi ${a.code || a.query || a.id || "?"}`;
      case "expense.update":
        return `Sửa khoản chi ${a.code || a.query || a.id || "?"}`;
      case "budget.set":
        return `Đặt ngân sách tháng ${fmtVnd(a.amount)}`;
      case "todo.create":
        return `Tạo việc: ${a.title}${a.when ? ` (${a.when})` : ""}`;
      case "todo.done":
        return `Đánh dấu xong: ${a.query || "#" + a.id}`;
      case "todo.delete":
        return `Xóa việc: ${a.query || "#" + a.id}`;
      case "note.create":
        return `Tạo ghi chú: ${a.text.slice(0, 80)}`;
      case "note.update":
        return `Sửa ghi chú ${a.query || "#" + a.id}`;
      case "note.delete":
        return `Xóa ghi chú ${a.query || "#" + a.id}`;
      case "memory.add":
        return `Nhớ: ${a.text.slice(0, 80)}`;
      case "memory.forget":
        return `Quên: ${a.query || "#" + a.id}`;
      case "clip.add":
        return `Lưu clipboard: ${a.text.slice(0, 60)}`;
      default:
        return a.type;
    }
  });
  return "Em hiểu anh muốn:\n" + lines.map((l) => `• ${l}`).join("\n")
    + "\nNhấn Xác nhận (hoặc trả lời có) để ghi — Hủy nếu sai.";
}
