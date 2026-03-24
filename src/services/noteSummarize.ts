import { z } from 'zod';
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

const OutSchema = z.object({
  summary: z.string(),
  bullets: z.array(z.string()).default([]),
});

const MAX_BODY_CHARS = 14_000;

function truncateBody(body: string): string {
  if (body.length <= MAX_BODY_CHARS) return body;
  return `${body.slice(0, MAX_BODY_CHARS)}\n\n[Truncated for summarization]`;
}

/** Offline fallback when no API key is configured (or as last resort). */
export function heuristicSummarize(title: string, body: string): { summary: string; bullets: string[] } {
  const text = body.trim();
  const sentences = text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
  const summary =
    sentences.slice(0, 2).join('. ') + (sentences.length ? '.' : '') ||
    (title.trim() ? `A short note titled “${title.trim()}”. Add more text for a richer summary.` : 'Add more text to summarize.');
  const bullets = sentences.slice(2, 6).map((s) => (s.startsWith('•') ? s : `• ${s}`));
  return { summary, bullets };
}

function parseJsonPayload(raw: string): { summary: string; bullets: string[] } {
  const trimmed = raw.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  const jsonStr = jsonMatch ? jsonMatch[0] : trimmed;
  const parsed = JSON.parse(jsonStr) as unknown;
  const out = OutSchema.safeParse(parsed);
  if (!out.success) {
    throw new Error('Invalid summary JSON from model');
  }
  return {
    summary: out.data.summary.trim(),
    bullets: out.data.bullets.map((b) => b.trim()).filter(Boolean),
  };
}

async function summarizeOpenAI(title: string, body: string): Promise<{ summary: string; bullets: string[] }> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error('OPENAI_API_KEY not set');

  const model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
  const userContent = `Title: ${title || '(untitled)'}\n\nContent:\n${body}`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      max_tokens: 900,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You summarize notes for a productivity app. Reply with only valid JSON: {"summary":"2-4 clear sentences","bullets":["short point",...]}. Bullets: 3-6 items, no markdown, no leading bullets in strings.',
        },
        { role: 'user', content: userContent },
      ],
    }),
  });

  const bodyText = await res.text();
  throwIfOpenAiNotOk(res, bodyText);

  const data = JSON.parse(bodyText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty response from OpenAI');
  return parseJsonPayload(raw);
}

async function summarizeGroq(title: string, body: string): Promise<{ summary: string; bullets: string[] }> {
  const key = getGroqApiKey();
  if (!key) throw new Error('GROQ_API_KEY not set');

  const model = process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile';
  const userContent = `Title: ${title || '(untitled)'}\n\nContent:\n${body}`;

  const res = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      max_tokens: 900,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You summarize notes for a productivity app. Reply with only valid JSON: {"summary":"2-4 clear sentences","bullets":["short point",...]}. Bullets: 3-6 items, no markdown, no leading bullets in strings.',
        },
        { role: 'user', content: userContent },
      ],
    }),
  });

  const bodyText = await res.text();
  throwIfOpenAiNotOk(res, bodyText);

  const data = JSON.parse(bodyText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty response from Groq');
  return parseJsonPayload(raw);
}

async function summarizeAnthropic(title: string, body: string): Promise<{ summary: string; bullets: string[] }> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new Error('ANTHROPIC_API_KEY not set');

  const model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514';
  const userContent = `Title: ${title || '(untitled)'}\n\nContent:\n${body}\n\nRespond with only valid JSON: {"summary":"...","bullets":["..."]}`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [{ role: 'user', content: userContent }],
      system:
        'You summarize notes. Output only a single JSON object with keys summary (string, 2-4 sentences) and bullets (array of 3-6 short strings). No markdown fences.',
    }),
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Anthropic HTTP ${res.status}: ${t.slice(0, 400)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = data.content?.find((c) => c.type === 'text')?.text;
  if (!text) throw new Error('Empty response from Anthropic');
  return parseJsonPayload(text);
}

export type SummarizeMode = 'openai' | 'anthropic' | 'groq' | 'heuristic';

/**
 * Uses OpenAI or Anthropic when keys are set (see AI_SUMMARIZE_PROVIDER); otherwise heuristic.
 */
export async function summarizeNote(
  title: string,
  body: string
): Promise<{ summary: string; bullets: string[]; mode: SummarizeMode }> {
  const t = title.trim();
  const b = truncateBody(body.trim());
  if (b.length < 8) {
    return {
      summary: 'Add a bit more text to generate a useful summary.',
      bullets: [],
      mode: 'heuristic',
    };
  }

  const provider = defaultedAiProvider();
  const hasOpenAI = !!process.env.OPENAI_API_KEY?.trim();
  const hasAnthropic = !!process.env.ANTHROPIC_API_KEY?.trim();
  const hasGroq = !!getGroqApiKey();

  if (provider === 'groq' && !hasGroq) {
    throw new Error(GROQ_KEY_MISSING);
  }

  if (!hasOpenAI && !hasAnthropic && !hasGroq) {
    return { ...heuristicSummarize(t, b), mode: 'heuristic' };
  }

  async function tryOpenAiThenFallbacks(): Promise<{ summary: string; bullets: string[]; mode: SummarizeMode }> {
    try {
      const r = await summarizeOpenAI(t, b);
      return { ...r, mode: 'openai' };
    } catch (e) {
      if (hasAnthropic && shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] OpenAI failed; using Anthropic', e);
        const r = await summarizeAnthropic(t, b);
        return { ...r, mode: 'anthropic' };
      }
      if (hasGroq && shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] OpenAI failed; using Groq', e);
        const r = await summarizeGroq(t, b);
        return { ...r, mode: 'groq' };
      }
      if (shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] OpenAI failed; using offline heuristic', e);
        return { ...heuristicSummarize(t, b), mode: 'heuristic' };
      }
      throw new Error(userFacingOpenAiMessage(e));
    }
  }

  async function tryGroqThenFallbacks(): Promise<{ summary: string; bullets: string[]; mode: SummarizeMode }> {
    try {
      const r = await summarizeGroq(t, b);
      return { ...r, mode: 'groq' };
    } catch (e) {
      if (hasAnthropic && shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] Groq failed; using Anthropic', e);
        const r = await summarizeAnthropic(t, b);
        return { ...r, mode: 'anthropic' };
      }
      if (hasOpenAI && shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] Groq failed; using OpenAI', e);
        try {
          const r = await summarizeOpenAI(t, b);
          return { ...r, mode: 'openai' };
        } catch (e2) {
          if (hasAnthropic && shouldFallbackFromOpenAI(e2)) {
            const r = await summarizeAnthropic(t, b);
            return { ...r, mode: 'anthropic' };
          }
          if (shouldFallbackFromOpenAI(e2)) {
            return { ...heuristicSummarize(t, b), mode: 'heuristic' };
          }
          throw new Error(userFacingOpenAiMessage(e2));
        }
      }
      if (shouldFallbackFromOpenAI(e)) {
        console.warn('[summarizeNote] Groq failed; using offline heuristic', e);
        return { ...heuristicSummarize(t, b), mode: 'heuristic' };
      }
      throw new Error(userFacingOpenAiMessage(e));
    }
  }

  if (provider === 'groq' && hasGroq) {
    return tryGroqThenFallbacks();
  }
  if (provider === 'anthropic' && hasAnthropic) {
    const r = await summarizeAnthropic(t, b);
    return { ...r, mode: 'anthropic' };
  }
  if (provider === 'openai' && hasOpenAI) {
    return tryOpenAiThenFallbacks();
  }
  if (hasGroq) {
    return tryGroqThenFallbacks();
  }
  if (hasAnthropic) {
    const r = await summarizeAnthropic(t, b);
    return { ...r, mode: 'anthropic' };
  }
  return tryOpenAiThenFallbacks();
}
