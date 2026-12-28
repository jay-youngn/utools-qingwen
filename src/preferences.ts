const LAST_ASSISTANT_KEY = "qingwen:last-assistant";

/** Last assistant picked on this machine; synced devices keep their own choice. */
export function readLastAssistantId(): string {
  try {
    return localStorage.getItem(LAST_ASSISTANT_KEY) || "";
  } catch {
    return "";
  }
}

export function writeLastAssistantId(id: string) {
  try {
    if (id) localStorage.setItem(LAST_ASSISTANT_KEY, id);
    else localStorage.removeItem(LAST_ASSISTANT_KEY);
  } catch {
    /* Storage unavailable: the selection still holds for this session. */
  }
}
