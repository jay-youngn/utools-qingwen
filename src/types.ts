export type Protocol = "responses" | "chat-completions";
export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  models: { id: string; name: string }[];
  tokenField: "max_completion_tokens" | "max_tokens";
  hasApiKey: boolean;
  /** Runtime-only flag: the saved doc marks a key, but this device has none. */
  keyMissing?: boolean;
}
export interface Assistant {
  id: string;
  name: string;
  systemPrompt: string;
  providerId: string;
  modelId: string;
  /** Emoji shown as the assistant's avatar; older records omit it and fall back to ✨. */
  avatar?: string;
  /** Defaults for new conversations; older records omit it and fall back to system defaults. */
  parameters?: Parameters;
  createdAt: number;
}
export interface Parameters {
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  stream: boolean;
  historyLimit: number | null;
}
export interface Conversation {
  id: string;
  assistantId: string;
  title: string;
  systemPrompt: string;
  providerId: string;
  modelId: string;
  parameters: Parameters;
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number;
}
/** Values a caller wants applied only when a conversation is actually created. */
export interface ConversationOverrides {
  providerId?: string;
  modelId?: string;
  parameters?: Parameters;
}
export interface ModelTarget {
  providerId: string;
  modelId: string;
}
export type MessageStatus =
  "completed" | "generating" | "error" | "cancelled" | "incomplete" | "refused";
export interface Message {
  id: string;
  conversationId: string;
  turnId: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  createdAt: number;
  error?: string;
  reason?: string;
}
export interface Snapshot {
  providers: Provider[];
  assistants: Assistant[];
  conversations: Conversation[];
  /** Older bridges returned every message here; storage now loads them lazily. */
  messages?: Message[];
}
export interface MessageHit {
  conversationId: string;
  snippet: string;
}
export interface ConnectionTestInput {
  provider: Provider;
  model: string;
  /** undefined keeps the saved encrypted key; "" tests without a key. */
  apiKey?: string;
}
export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}
export type RecordKind = "assistant" | "conversation" | "message";
export type RecordValue = Assistant | Conversation | Message;
export interface GenerationRequest {
  requestId: string;
  providerId: string;
  model: string;
  instructions: string;
  messages: { role: "user" | "assistant"; content: string }[];
  parameters: Parameters;
}
export type GenerationEvent =
  | { type: "delta"; text: string }
  | {
      type: "done";
      text: string;
      status: "completed" | "incomplete" | "refused";
      reason?: string;
    }
  | { type: "error"; error: { code: string; message: string } }
  | { type: "cancelled" };
export type EnterIntent = "focus" | "new-chat";
export interface Bridge {
  mode: "utools" | "preview";
  load(): Snapshot;
  loadMessages(conversationId: string): Message[];
  searchMessages(query: string): MessageHit[];
  removeConversationMessages(conversationId: string): void;
  save(kind: RecordKind, value: RecordValue): void;
  remove(kind: RecordKind, id: string, conversationId?: string): void;
  saveProvider(provider: Provider, newKey?: string): Provider;
  removeProvider(id: string): void;
  testConnection(input: ConnectionTestInput): Promise<ConnectionTestResult>;
  start(
    input: GenerationRequest,
    callback: (event: GenerationEvent) => void,
  ): void;
  cancel(requestId: string): void;
  copyText(text: string): void | Promise<void>;
  openExternal(url: string): void;
  onEnter(callback: (intent: EnterIntent) => void): () => void;
  onDataChange(callback: () => void): () => void;
}
declare global {
  interface Window {
    aiAssistant?: Bridge;
  }
}
