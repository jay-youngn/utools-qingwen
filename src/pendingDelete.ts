/**
 * 待删除会话登记表。
 *
 * 批量删除是「立即软删 + 延迟硬删」：点击确认后立刻把会话从列表隐藏，
 * 库中记录原样保留，直到 purgeAt 到点才真正删除。撤销只在 Toast 存活期内可用，
 * 因此每条记录的 purgeAt 必须晚于撤销入口消失的时间（Toast 5s < purge 8s）；
 * 合并连续删除的撤销窗口时，也必须同步延长已合并会话的 purgeAt。
 *
 * 记录落在本机 localStorage，不参与 uTools 同步：另一台设备上这些会话仍可见，
 * 本机到点删除后会随同步一起消失。localStorage 不可用时退化为仅内存，
 * 本次会话内仍可撤销，只是重载后不再补删。
 */
const KEY = "qingwen:pending-delete";

export interface PendingDeleteEntry {
  assistantId: string;
  /** 硬删执行时间戳（毫秒）。 */
  purgeAt: number;
}

export type PendingDeleteMap = Record<string, PendingDeleteEntry>;

/** 撤销 Toast 的存活时长；倒计时环动画与之保持一致。 */
export const UNDO_WINDOW = 5000;
/** Toast 消失后的余量，覆盖收尾动画与最后一次点击的派发。 */
export const PURGE_GRACE = 3000;
/** 软删到硬删的默认延迟：Toast 5 秒 + 3 秒余量。 */
export const PURGE_DELAY = UNDO_WINDOW + PURGE_GRACE;

let memory: PendingDeleteMap = {};

function sanitize(raw: unknown): PendingDeleteMap {
  const result: PendingDeleteMap = {};
  if (!raw || typeof raw !== "object") return result;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !value || typeof value !== "object") continue;
    const entry = value as Partial<PendingDeleteEntry>;
    if (
      typeof entry.purgeAt !== "number" ||
      !Number.isFinite(entry.purgeAt) ||
      typeof entry.assistantId !== "string"
    )
      continue;
    result[id] = { assistantId: entry.assistantId, purgeAt: entry.purgeAt };
  }
  return result;
}

export function readPendingDelete(): PendingDeleteMap {
  try {
    const raw = localStorage.getItem(KEY);
    // 存储可读但没有记录：视为空表，不能回退到内存副本，否则上一次会话的条目会残留。
    const parsed = sanitize(raw ? JSON.parse(raw) : null);
    memory = parsed;
    return { ...parsed };
  } catch {
    return { ...memory };
  }
}

export function writePendingDelete(map: PendingDeleteMap) {
  memory = { ...map };
  try {
    if (Object.keys(map).length) localStorage.setItem(KEY, JSON.stringify(map));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    /* 存储不可用或已满：保留内存副本，本次会话内仍可撤销。 */
    return false;
  }
}
