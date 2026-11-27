import { Ctx, getS } from "../config";

/** One model per task. Each is a setting (editable on the web) with a cheap default. */
export type ModelKind = "chat" | "vision" | "audio" | "parse" | "embed";

export const modelFor = (c: Ctx, kind: ModelKind): string => getS(c, `model_${kind}`).trim() || getS(c, "model_chat");

/** Workers AI error 4006: the daily free neuron allocation is used up (resets 00:00 UTC). */
export const isQuotaError = (e: unknown) => /4006|daily free allocation|neurons/i.test(String((e as Error)?.message ?? e));
export const QUOTA_MSG = "Hết lượt AI miễn phí hôm nay. Bot sẽ trả lời lại sau 7h sáng (00:00 UTC).";

export const aiErrorText = (e: unknown) =>
  isQuotaError(e) ? QUOTA_MSG : "Không thể kết nối Workers AI: " + String((e as Error)?.message ?? e);
