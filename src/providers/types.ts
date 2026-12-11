export type ProviderRole = "system" | "user" | "assistant" | "tool";

export type ProviderToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type ChatMessage = {
  role: ProviderRole;
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ProviderToolCall[];
};

export type ProviderToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type ChatRequest = {
  messages: ChatMessage[];
  tools?: ProviderToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
};

export type TokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
};

export type ChatResponse = {
  content: string;
  toolCalls: ProviderToolCall[];
  provider: string;
  model: string;
  finishReason?: string;
  usage?: TokenUsage;
};

export interface ModelProvider {
  readonly id: string;
  readonly type: string;
  readonly model: string;
  readonly supportsTools: boolean;
  chat(request: ChatRequest): Promise<ChatResponse>;
}
