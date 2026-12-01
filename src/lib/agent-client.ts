import { agentEventSchema, type AgentRequest, type AgentAnswer } from './schema';

type Handlers = { onStage: (stage: string) => void; onPreview?: (message: string) => void };
const MAX_EVENT_SIZE = 1_000_000;

export async function readAgentStream(
  body: ReadableStream<Uint8Array>,
  revision: string,
  handlers: Handlers,
): Promise<AgentAnswer | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  let answer: AgentAnswer | null = null;
  const consume = (line: string) => {
    if (!line.trim() || completed) return;
    if (line.length > MAX_EVENT_SIZE) throw new Error('The companion response is too large.');
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error('The companion sent an incomplete response. Try again.');
    }
    const parsed = agentEventSchema.safeParse(raw);
    if (!parsed.success) throw new Error('The companion sent an invalid response. Try again.');
    const event = parsed.data;
    if (event.type === 'stage') handlers.onStage(event.stage);
    if (event.type === 'preview') handlers.onPreview?.(event.message);
    if (event.type === 'error') throw new Error(event.message);
    if (event.type === 'result') {
      if (event.revision !== revision)
        throw new Error('This reply belongs to an older request. Try again.');
      answer = event.answer;
      completed = true;
    }
  };
  try {
    while (!completed) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) consume(line);
      if (buffer.length > MAX_EVENT_SIZE) throw new Error('The companion response is too large.');
      if (done) {
        consume(buffer);
        break;
      }
    }
    if (!completed)
      throw new Error('The connection ended before your companion finished. Try again.');
    return answer;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function askAgent(
  request: AgentRequest,
  signal: AbortSignal,
  onStage: (stage: string) => void,
  onPreview?: (message: string) => void,
): Promise<AgentAnswer | null> {
  const response = await fetch('/api/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Your companion couldn’t connect. Try again in a moment.');
  }
  if (!response.body) throw new Error('Your companion returned an empty response. Try again.');
  return readAgentStream(response.body, request.revision, { onStage, onPreview });
}
