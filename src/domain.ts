import type {
  Assistant,
  Conversation,
  Message,
  Parameters,
  Protocol,
  Provider,
} from "./types";

export const makeId = () => crypto.randomUUID();
export const defaultParameters = (): Parameters => ({
  temperature: null,
  topP: null,
  maxTokens: null,
  stream: true,
  historyLimit: null,
});
export const DEFAULT_AVATAR = "✨";
/** Legacy assistants have no avatar field; fall back to the sparkles default. */
export function assistantAvatar(assistant?: { avatar?: string }): string {
  return assistant?.avatar?.trim() || DEFAULT_AVATAR;
}
/** Assistant-level defaults; missing or partial legacy values fall back field by field. */
export function assistantParameters(assistant?: {
  parameters?: Parameters;
}): Parameters {
  const defaults = defaultParameters();
  const own = assistant?.parameters;
  if (!own) return defaults;
  return {
    temperature: own.temperature ?? defaults.temperature,
    topP: own.topP ?? defaults.topP,
    maxTokens: own.maxTokens ?? defaults.maxTokens,
    stream: own.stream ?? defaults.stream,
    historyLimit: own.historyLimit ?? defaults.historyLimit,
  };
}
export function createConversation(assistant: Assistant): Conversation {
  const now = Date.now();
  return {
    id: makeId(),
    assistantId: assistant.id,
    title: "新聊天",
    systemPrompt: assistant.systemPrompt,
    providerId: assistant.providerId,
    modelId: assistant.modelId,
    parameters: assistantParameters(assistant),
    createdAt: now,
    updatedAt: now,
  };
}
export function validateParameters(
  parameters: Parameters,
  protocol: Protocol,
): string {
  for (const [value, min, max, integer, label] of [
    [parameters.temperature, 0, 2, false, "模型温度"],
    [parameters.topP, 0, 1, false, "Top-P"],
    [
      parameters.maxTokens,
      protocol === "responses" ? 16 : 1,
      Number.MAX_SAFE_INTEGER,
      true,
      "最大 Token 数",
    ],
    [
      parameters.historyLimit,
      0,
      Number.MAX_SAFE_INTEGER,
      true,
      "保留最近消息数",
    ],
  ] as const) {
    if (value === null) continue;
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (integer && !Number.isInteger(value))
    )
      return `${label}需为不小于 ${min}${max < 100 ? `、不大于 ${max}` : ""} 的${integer ? "整数" : "数值"}`;
  }
  return "";
}
export function validateProvider(provider: Provider): string {
  if (!provider.name.trim()) return "请输入供应商名称";
  try {
    const url = new URL(provider.baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return "根地址需为 HTTP(S) 地址，不含凭据、查询参数或片段";
  } catch {
    return "请输入完整的 API 根地址，例如 https://api.example.com/v1";
  }
  if (
    !provider.models.length ||
    provider.models.some((model) => !model.id.trim())
  )
    return "请至少添加一个有效的模型 ID";
  if (
    new Set(provider.models.map((model) => model.id.trim())).size !==
    provider.models.length
  )
    return "模型 ID 不能重复";
  return "";
}
export function contextMessages(
  messages: Message[],
  current: Message,
  limit: number | null,
) {
  const history = messages.filter(
    (message) => message.conversationId === current.conversationId,
  );
  const currentIndex = history.findIndex(
    (message) => message.id === current.id,
  );
  const before = currentIndex < 0 ? history : history.slice(0, currentIndex);
  // A failed/cancelled turn is excluded as a whole; the limit counts individual messages.
  const completedTurns = new Set(
    before
      .filter(
        (message) =>
          message.role === "assistant" && message.status === "completed",
      )
      .map((message) => message.turnId),
  );
  const eligible = before.filter(
    (message) =>
      completedTurns.has(message.turnId) && message.status === "completed",
  );
  const selected =
    limit === null ? eligible : limit === 0 ? [] : eligible.slice(-limit);
  return [...selected, current].map(({ role, content }) => ({ role, content }));
}
export const modelValue = (providerId: string, modelId: string) =>
  JSON.stringify([providerId, modelId]);
export function parseModelValue(value: string): [string, string] {
  if (!value) return ["", ""];
  return JSON.parse(value) as [string, string];
}
