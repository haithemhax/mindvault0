/**
 * Normalized errors from OpenAI REST responses (quota, rate limits, etc.).
 */
export class OpenAiHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly openaiCode?: string,
    public readonly rawBody?: string
  ) {
    super(message);
    this.name = 'OpenAiHttpError';
  }
}

export function throwIfOpenAiNotOk(res: Response, bodyText: string): void {
  if (res.ok) return;

  let message = bodyText.slice(0, 600);
  let code: string | undefined;
  try {
    const j = JSON.parse(bodyText) as { error?: { message?: string; code?: string; type?: string } };
    if (typeof j.error?.message === 'string') message = j.error.message;
    if (typeof j.error?.code === 'string') code = j.error.code;
  } catch {
    /* keep raw slice */
  }

  throw new OpenAiHttpError(message, res.status, code, bodyText);
}

/** True when trying Anthropic (or another provider) may succeed. */
export function shouldFallbackFromOpenAI(err: unknown): boolean {
  if (!(err instanceof OpenAiHttpError)) return false;
  if (err.status === 429) {
    return (
      err.openaiCode === 'insufficient_quota' ||
      err.openaiCode === 'rate_limit_exceeded' ||
      err.openaiCode === 'billing_hard_limit_reached' ||
      err.openaiCode === undefined
    );
  }
  if (err.status === 402) return true;
  return false;
}

export function userFacingOpenAiMessage(err: unknown): string {
  if (err instanceof OpenAiHttpError) {
    if (err.status === 401) {
      return (
        'OpenAI API key is invalid or expired. Check OPENAI_API_KEY in your API .env or create a new key at https://platform.openai.com/api-keys'
      );
    }
    if (err.status === 429 && err.openaiCode === 'insufficient_quota') {
      return (
        'OpenAI: no quota or billing on this API key. Add billing at https://platform.openai.com/account/billing ' +
        'or switch to Groq: set GROQ_API_KEY and AI_SUMMARIZE_PROVIDER=groq, or use Anthropic (ANTHROPIC_API_KEY).'
      );
    }
    if (err.status === 429) {
      return `OpenAI rate limit: ${err.message}. Wait a moment or use Anthropic as fallback in .env.`;
    }
    return `OpenAI error (${err.status}): ${err.message}`;
  }
  if (err instanceof Error) return err.message;
  return 'OpenAI request failed';
}
