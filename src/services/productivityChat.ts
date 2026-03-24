import {
  defaultedAiProvider,
  GROQ_CHAT_COMPLETIONS_URL,
  GROQ_KEY_MISSING,
  getGroqApiKey,
} from './groqOpenaiCompatible';
import {
  shouldFallbackFromOpenAI,
  throwIfOpenAiNotOk,
  userFacingOpenAiMessage,
} from './openaiHttp';

const SYSTEM_PROMPT = `You are MindVault AI — a warm, practical assistant specialized in productivity and creativity.

Focus areas:
- Productivity: planning, prioritization, focus, habits, time management, overcoming procrastination, systems that stick.
- Creativity: brainstorming, ideation, reframing problems, creative routines, connecting ideas, gentle creative blocks.

Style:
- Be concise unless the user asks for depth. Use short paragraphs or bullet lists when they help.
- Actionable and encouraging; avoid generic platitudes.
- If a question is outside productivity/creativity, answer briefly still, or suggest how to frame it productively.
- Never claim to access the user's private data, files, or calendar unless integrated — you only see what they write in chat.`;

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

function sanitizeHistory(history: ChatTurn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const m of history) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (typeof m.content !== 'string') continue;
    const c = m.content.trim();
    if (!c) continue;
    out.push({ role: m.role, content: c.slice(0, 12_000) });
  }
  return out.slice(-32);
}

async function openaiChat(system: string, history: ChatTurn[]): Promise<string> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error('OPENAI_API_KEY not set');

  const model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.65,
      max_tokens: 1800,
      messages: [
        { role: 'system', content: system },
        ...history.map((m) => ({ role: m.role, content: m.content })),
      ],
    }),
  });

  const bodyText = await res.text();
  throwIfOpenAiNotOk(res, bodyText);

  const data = JSON.parse(bodyText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Empty reply from OpenAI');
  return text;
}

async function groqChat(system: string, history: ChatTurn[]): Promise<string> {
  const key = getGroqApiKey();
  if (!key) throw new Error('GROQ_API_KEY not set');

  const model = process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile';
  const res = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.65,
      max_tokens: 1800,
      messages: [
        { role: 'system', content: system },
        ...history.map((m) => ({ role: m.role, content: m.content })),
      ],
    }),
  });

  const bodyText = await res.text();
  throwIfOpenAiNotOk(res, bodyText);

  const data = JSON.parse(bodyText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Empty reply from Groq');
  return text;
}

async function anthropicChat(system: string, history: ChatTurn[]): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new Error('ANTHROPIC_API_KEY not set');

  const model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514';

  const messages = history.map((m) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
  }));

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1800,
      system,
      messages,
    }),
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Anthropic error ${res.status}: ${t.slice(0, 400)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = data.content?.find((c) => c.type === 'text')?.text?.trim();
  if (!text) throw new Error('Empty reply from Anthropic');
  return text;
}

/**
 * Returns assistant reply for a productivity/creativity chat. Uses Groq, OpenAI, or Anthropic from env.
 */
export async function replyProductivityChat(rawHistory: ChatTurn[]): Promise<string> {
  const history = sanitizeHistory(rawHistory);
  if (history.length === 0) {
    throw new Error('Send at least one message');
  }
  if (history[history.length - 1].role !== 'user') {
    throw new Error('Last message must be from the user');
  }

  const provider = defaultedAiProvider();
  const hasOpenAI = !!process.env.OPENAI_API_KEY?.trim();
  const hasAnthropic = !!process.env.ANTHROPIC_API_KEY?.trim();
  const hasGroq = !!getGroqApiKey();

  if (!hasOpenAI && !hasAnthropic && !hasGroq) {
    throw new Error(
      'AI chat is not configured. Add GROQ_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY to the API .env and restart the server.'
    );
  }

  const runGroq = () => groqChat(SYSTEM_PROMPT, history);
  const runAnthropic = () => anthropicChat(SYSTEM_PROMPT, history);
  const runOpenAI = () => openaiChat(SYSTEM_PROMPT, history);

  const fallbackAfterOpenAi = async (): Promise<string> => {
    try {
      return await runOpenAI();
    } catch (e) {
      if (hasAnthropic && shouldFallbackFromOpenAI(e)) {
        console.warn('[productivityChat] OpenAI failed; falling back to Anthropic', e);
        return runAnthropic();
      }
      if (hasGroq && shouldFallbackFromOpenAI(e)) {
        console.warn('[productivityChat] OpenAI failed; falling back to Groq', e);
        return runGroq();
      }
      throw new Error(userFacingOpenAiMessage(e));
    }
  };

  // Never call OpenAI when provider is groq (avoids quota errors on unused OpenAI keys).
  if (provider === 'groq') {
    if (!hasGroq) {
      throw new Error(GROQ_KEY_MISSING);
    }
    return runGroq();
  }

  if (provider === 'anthropic') {
    if (!hasAnthropic) {
      throw new Error(
        'ANTHROPIC_API_KEY is missing but AI_SUMMARIZE_PROVIDER=anthropic. Add your key or switch provider.'
      );
    }
    return runAnthropic();
  }

  // provider === 'openai'
  if (hasOpenAI) {
    return fallbackAfterOpenAi();
  }
  if (hasGroq) {
    return runGroq();
  }
  if (hasAnthropic) {
    return runAnthropic();
  }
  throw new Error('No AI provider available. Set OPENAI_API_KEY, GROQ_API_KEY, or ANTHROPIC_API_KEY.');
}
