const LAST_ASSISTANT_KEY = "qingwen:last-assistant";
const LAST_CONVERSATIONS_KEY = "qingwen:last-conversation-by-assistant";

export function readLastConversationByAssistant(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LAST_CONVERSATIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => typeof value === "string"),
    );
  } catch {
    return {};
  }
}

export function writeLastConversationByAssistant(
  selections: Record<string, string>,
) {
  try {
    if (Object.keys(selections).length)
      localStorage.setItem(LAST_CONVERSATIONS_KEY, JSON.stringify(selections));
    else localStorage.removeItem(LAST_CONVERSATIONS_KEY);
  } catch {
    /* The store retains its own selection map when local storage is unavailable. */
  }
}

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
