// One Gemini generateContent call shared by the writing (cv-summary, job-description) and review (cv-review) functions.

export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

export type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } };

export type GeminiRequest = {
  key: string;
  instruction: string;
  parts: GeminiPart[];
  maxOutputTokens: number;
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  thinkingLevel?: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  timeoutMs?: number;
  model?: string;
  /** Extra attempts after a 429 / 5xx from Gemini (not after a timeout), with backoff. Default 0. */
  retries?: number;
};

export type GeminiResult =
  | { ok: true; text: string; finishReason: string }
  | { ok: false; status?: number; reason: 'http' | 'empty' | 'network'; retryAfterMs?: number };

type GeminiResponse = {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
};

const retryable = (result: GeminiResult) => !result.ok && result.reason === 'http' && (result.status === 429 || (result.status ?? 0) >= 500);

export async function callGemini(request: GeminiRequest): Promise<GeminiResult> {
  let result = await callOnce(request);
  for (let attempt = 1; attempt <= (request.retries ?? 0) && retryable(result); attempt++) {
    const hinted = !result.ok ? result.retryAfterMs : undefined;
    await new Promise(resolve => setTimeout(resolve, Math.min(hinted ?? 2000 * attempt, 8000)));
    result = await callOnce(request);
  }
  return result;
}

async function callOnce(request: GeminiRequest): Promise<GeminiResult> {
  const model = request.model || DEFAULT_GEMINI_MODEL;
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': request.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.instruction }] },
        contents: [{ role: 'user', parts: request.parts }],
        generationConfig: {
          temperature: request.temperature ?? 0.3,
          thinkingConfig: { thinkingLevel: request.thinkingLevel ?? 'MINIMAL' },
          maxOutputTokens: request.maxOutputTokens,
          ...(request.responseSchema ? { responseMimeType: 'application/json', responseJsonSchema: request.responseSchema } : {}),
        },
      }),
      signal: AbortSignal.timeout(request.timeoutMs ?? 20000),
    });
    if (!response.ok) {
      const seconds = Number(response.headers.get('retry-after'));
      await response.body?.cancel();
      return { ok: false, status: response.status, reason: 'http', retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined };
    }
    const result: GeminiResponse = await response.json();
    const candidate = result.candidates?.[0];
    const text = candidate?.content?.parts?.filter(part => !part.thought).map(part => part.text ?? '').join('').trim();
    if (!text) return { ok: false, reason: 'empty' };
    return { ok: true, text, finishReason: candidate?.finishReason ?? '' };
  } catch (error) {
    return { ok: false, reason: 'network', status: error instanceof Error && error.name === 'TimeoutError' ? 504 : undefined };
  }
}
