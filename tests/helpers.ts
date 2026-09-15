import { vi } from "vitest";
import type {
  Assistant,
  Bridge,
  GenerationEvent,
  GenerationRequest,
  Provider,
  Snapshot,
} from "../src/types";

export const provider: Provider = {
  id: "provider-1",
  name: "测试供应商",
  baseUrl: "http://127.0.0.1:1234/v1",
  protocol: "responses",
  models: [{ id: "test-model", name: "测试模型" }],
  tokenField: "max_completion_tokens",
  hasApiKey: false,
};
export const assistant: Assistant = {
  id: "assistant-1",
  name: "测试助手",
  systemPrompt: "原始系统提示词",
  providerId: provider.id,
  modelId: "test-model",
  createdAt: 1,
};
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export function memoryBridge(seed: Partial<Snapshot> = {}) {
  const data: Snapshot = clone({
    providers: [provider],
    assistants: [assistant],
    conversations: [],
    messages: [],
    ...seed,
  });
  const secrets = new Map<string, string>();
  const requests = new Map<
    string,
    { input: GenerationRequest; emit: (event: GenerationEvent) => void }
  >();
  const lists = {
    assistant: data.assistants,
    conversation: data.conversations,
    message: data.messages,
  };
  const bridge: Bridge = {
    mode: "utools",
    load: vi.fn(() => clone(data)),
    save: vi.fn<Bridge["save"]>((kind, value) => {
      const list = lists[kind] as { id: string }[];
      const index = list.findIndex((item) => item.id === value.id);
      if (index < 0) list.push(clone(value));
      else list[index] = clone(value);
    }),
    remove: vi.fn<Bridge["remove"]>((kind, id) => {
      const list = lists[kind];
      const i = list.findIndex((item) => item.id === id);
      if (i >= 0) list.splice(i, 1);
    }),
    saveProvider: vi.fn((value, key) => {
      if (key !== undefined) {
        if (key) secrets.set(value.id, key);
        else secrets.delete(value.id);
      }
      const record = clone({ ...value, hasApiKey: secrets.has(value.id) });
      const index = data.providers.findIndex((item) => item.id === value.id);
      if (index < 0) data.providers.push(record);
      else data.providers[index] = record;
      return clone(record);
    }),
    removeProvider: vi.fn((id) => {
      const i = data.providers.findIndex((item) => item.id === id);
      if (i >= 0) data.providers.splice(i, 1);
      secrets.delete(id);
    }),
    start: vi.fn((input, emit) => {
      requests.set(input.requestId, { input: clone(input), emit });
    }),
    cancel: vi.fn((id) => {
      requests.get(id)?.emit({ type: "cancelled" });
    }),
    copyText: vi.fn(),
    openExternal: vi.fn(),
    onEnter: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
  };
  return {
    bridge,
    data,
    secrets,
    requests,
    latest: () => [...requests.values()].at(-1)!,
  };
}
