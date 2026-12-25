export type Protocol = "responses" | "chat-completions";
export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  models: { id: string; name: string }[];
  tokenField: "max_completion_tokens" | "max_tokens";
  hasApiKey: boolean;
}
export interface Assistant {
  id: string;
  name: string;
  systemPrompt: string;
  providerId: string;
  modelId: string;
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
  messages: Message[];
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
export interface Bridge {
  mode: "utools" | "preview";
  load(): Snapshot;
  save(kind: RecordKind, value: RecordValue): void;
  remove(kind: RecordKind, id: string): void;
  saveProvider(provider: Provider, newKey?: string): Provider;
  removeProvider(id: string): void;
  start(
    input: GenerationRequest,
    callback: (event: GenerationEvent) => void,
  ): void;
  cancel(requestId: string): void;
  copyText(text: string): void | Promise<void>;
  openExternal(url: string): void;
  onEnter(callback: () => void): () => void;
  onDataChange(callback: () => void): () => void;
}
declare global {
  interface Window {
    aiAssistant?: Bridge;
  }
}
