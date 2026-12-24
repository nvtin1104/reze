import { Ctx, DEFAULTS, getS } from "../config";
import { ModelKind } from "./presets";

export { MODEL_PRESETS } from "./presets";

/** Provider / non-Workers-AI ids (need AI Gateway Unified Billing). Force free @cf defaults instead. */
const isProviderModel = (id: string) => Boolean(id) && !id.startsWith("@cf/");

export const modelFor = (c: Ctx, kind: ModelKind): string => {
  const raw = getS(c, `model_${kind}`).trim() || getS(c, "model_chat") || DEFAULTS[`model_${kind}`] || DEFAULTS.model_chat;
  if (isProviderModel(raw)) return DEFAULTS[`model_${kind}`] || DEFAULTS.model_chat;
  return raw;
};

/** Workers AI error 4006: the daily free neuron allocation is used up (resets 00:00 UTC). */
export const isQuotaError = (e: unknown) => /4006|daily free allocation|neurons/i.test(String((e as Error)?.message ?? e));
export const QUOTA_MSG = "Hết lượt AI miễn phí hôm nay. Bot sẽ trả lời lại sau 7h sáng (00:00 UTC).";

/** Legacy: third-party models via AI Gateway Unified Billing (no longer selectable in UI). */
export const isBillingError = (e: unknown) =>
  /2021|insufficient unified billing|unified billing credits|add additional credits/i.test(String((e as Error)?.message ?? e));
export const BILLING_MSG =
  "Hết credit AI Gateway (model nhà cung cấp). Bot đã chuyển sang model Workers AI miễn phí (@cf/…). Thử lại; nếu vẫn lỗi, reset Model AI về mặc định trong Cài đặt.";

export const aiErrorText = (e: unknown) =>
  isQuotaError(e) ? QUOTA_MSG
  : isBillingError(e) ? BILLING_MSG
  : "Không thể kết nối Workers AI: " + String((e as Error)?.message ?? e);
