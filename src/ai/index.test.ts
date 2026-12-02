import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getAiClient, getDefaultModel, getImportModel, setAiClientForTests } from '@/ai'
import { AnthropicAiClient } from '@/ai/anthropic'
import { OpencodeAiClient } from '@/ai/opencode'
import { AppError } from '@/lib/errors'
import { FakeAiClient } from '@/test/fake-ai'

const ENV_KEYS = [
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENCODE_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_MODEL_IMPORT',
  'OPENCODE_MODEL',
  'OPENCODE_MODEL_IMPORT',
] as const
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  setAiClientForTests(null)
})

afterEach(() => {
  setAiClientForTests(null)
  vi.unstubAllGlobals()
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe('default and import models', () => {
  it('defaults to claude-haiku-5-5 for Anthropic and OpenCode', () => {
    expect(getDefaultModel()).toBe('claude-haiku-5-5')
    expect(getImportModel()).toBe('claude-haiku-5-5')

    process.env.ANTHROPIC_API_KEY = 'a'
    expect(getDefaultModel()).toBe('claude-haiku-5-5')

    delete process.env.ANTHROPIC_API_KEY
    process.env.OPENCODE_API_KEY = 'b'
    expect(getDefaultModel()).toBe('claude-haiku-5-5')
    expect(getImportModel()).toBe('claude-haiku-5-5')
  })

  it('anthropic provider reads ANTHROPIC_MODEL and ANTHROPIC_MODEL_IMPORT', () => {
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-5-5'
    expect(getDefaultModel()).toBe('claude-sonnet-5-5')
    expect(getImportModel()).toBe('claude-sonnet-5-5')

    process.env.ANTHROPIC_MODEL_IMPORT = 'claude-haiku-5-5'
    expect(getImportModel()).toBe('claude-haiku-5-5')
  })

  it('opencode provider reads OPENCODE_MODEL and OPENCODE_MODEL_IMPORT, not the Anthropic vars', () => {
    process.env.OPENCODE_API_KEY = 'b'
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-5-5'
    process.env.OPENCODE_MODEL = 'qwen3.8-flash'
    expect(getDefaultModel()).toBe('qwen3.8-flash')
    expect(getImportModel()).toBe('qwen3.8-flash')

    process.env.OPENCODE_MODEL_IMPORT = 'claude-haiku-5-5'
    expect(getImportModel()).toBe('claude-haiku-5-5')
  })

  it('ignores blank model env values', () => {
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.ANTHROPIC_MODEL = '  '
    expect(getDefaultModel()).toBe('claude-haiku-5-5')
  })
})

describe('getAiClient', () => {
  it('throws AI_ERROR with the Korean key message when no key is set', () => {
    let caught: unknown
    try {
      getAiClient()
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('AI_ERROR')
    expect((caught as AppError).message).toBe('AI 키가 설정되지 않아 AI 기능을 쓸 수 없어요.')
  })

  it('does not cache the client when no provider resolves', () => {
    expect(() => getAiClient()).toThrow(AppError)
    process.env.ANTHROPIC_API_KEY = 'a'
    expect(getAiClient()).toBeInstanceOf(AnthropicAiClient)
  })

  it('returns the Anthropic client when ANTHROPIC_API_KEY is set', () => {
    process.env.ANTHROPIC_API_KEY = 'a'
    const client = getAiClient()
    expect(client).toBeInstanceOf(AnthropicAiClient)
    expect(client.provider).toBe('anthropic')
    expect(client.defaultModel).toBe('claude-haiku-5-5')
  })

  it('returns the OpenCode Go client when only OPENCODE_API_KEY is set', () => {
    process.env.OPENCODE_API_KEY = 'b'
    process.env.OPENCODE_MODEL = 'qwen3.8-flash'
    const client = getAiClient()
    expect(client).toBeInstanceOf(OpencodeAiClient)
    expect(client.provider).toBe('opencode')
    expect(client.defaultModel).toBe('qwen3.8-flash')
  })

  it('AI_PROVIDER=opencode picks the OpenCode Go client over the Anthropic key when its own key is set', () => {
    process.env.AI_PROVIDER = 'opencode'
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.OPENCODE_API_KEY = 'b'
    expect(getAiClient()).toBeInstanceOf(OpencodeAiClient)
  })

  it('AI_PROVIDER=opencode without OPENCODE_API_KEY falls back to the Anthropic key', () => {
    process.env.AI_PROVIDER = 'opencode'
    process.env.ANTHROPIC_API_KEY = 'a'
    expect(getAiClient()).toBeInstanceOf(AnthropicAiClient)
  })

  it('sends Sol requests with medium reasoning directly to OpenAI', async () => {
    process.env.AI_PROVIDER = 'openai'
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.OPENAI_API_KEY = 'openai-test-key'
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"네"}' }] }],
      }),
    )
    vi.stubGlobal('fetch', fetchImpl)

    const client = getAiClient()
    expect(client.provider).toBe('openai')
    expect(client.defaultModel).toBe('gpt-6.2-sol')
    expect(getDefaultModel()).toBe(client.defaultModel)
    expect(getImportModel()).toBe(client.defaultModel)
    const args = {
      system: '시스템',
      prompt: '질문',
      schema: z.object({ answer: z.string() }),
      effort: 'low',
      maxTokens: 500,
      task: { name: 'proofread', input: {} },
    } as const
    const result = await client.generateObject(args)

    expect(result.object).toEqual({ answer: '네' })
    const [url, request] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/responses')
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer openai-test-key')
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: 'gpt-6.2-sol',
      reasoning: { effort: 'medium' },
      store: false,
    })

    fetchImpl.mockResolvedValueOnce(
      Response.json({ error: { message: 'reasoning effort rejected' } }, { status: 400 }),
    )
    await expect(client.generateObject(args)).rejects.toThrow('HTTP 400')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('an unknown AI_PROVIDER=fake falls back to the key-based provider', () => {
    process.env.AI_PROVIDER = 'fake'
    process.env.OPENCODE_API_KEY = 'b'
    expect(getAiClient()).toBeInstanceOf(OpencodeAiClient)
  })

  it('returns the override set for tests', () => {
    const fake = new FakeAiClient()
    setAiClientForTests(fake)
    expect(getAiClient()).toBe(fake)
  })
})
