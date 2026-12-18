export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
export type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };
export interface ChatRequest { model: string; system?: string; messages: Message[]; tools?: ToolDef[]; maxTokens?: number }
export interface ChatResponse { text: string; toolCalls: ToolCall[]; stopReason: 'stop' | 'tool_use' | 'length' | 'other'; usage: { inputTokens: number; outputTokens: number } }
export interface CallOptions { apiKey: string; signal?: AbortSignal; fetch?: typeof fetch; baseUrl?: string;
  /** If set, the provider streams and calls this with each text delta; the full ChatResponse is still returned. */
  onTextDelta?: (delta: string) => void }
export interface Provider { id: ProviderId; chat(req: ChatRequest, opts: CallOptions): Promise<ChatResponse> }
export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'opencode';
export class ProviderError extends Error {
  constructor(public provider: string, public status: number, public body: string) { super(`${provider} API error ${status}: ${body.slice(0, 300)}`); }
}
