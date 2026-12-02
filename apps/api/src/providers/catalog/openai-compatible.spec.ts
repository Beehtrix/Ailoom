// SPDX-License-Identifier: AGPL-3.0-only
import { generateText } from 'ai';
import { getGlobalDispatcher, type MockAgent } from 'undici';
import { describe, expect, it } from 'vitest';

import { asCredentialId, asWorkspaceId } from '../../db/ids';
import type { ResolvedCredential } from '../types';
import { openaiCompatible } from './openai-compatible';

function credential(over: Partial<ResolvedCredential> = {}): ResolvedCredential {
  return {
    id: asCredentialId('0192f8a1-7c3e-7a4b-9c2d-1e2f3a4b5c01'),
    workspaceId: asWorkspaceId('0192f8a1-7c3e-7a4b-9c2d-1e2f3a4b5c02'),
    provider: 'openai_compatible',
    apiKey: 'local-key',
    baseUrl: 'http://localhost:1234/v1',
    updatedAt: new Date(0),
    ...over,
  };
}

const agent = (): MockAgent => getGlobalDispatcher() as MockAgent;

describe('openai-compatible catalog', () => {
  it('lists models from the configured base URL with a bearer key', async () => {
    agent()
      .get('http://localhost:1234')
      .intercept({ path: '/v1/models', headers: { authorization: 'Bearer local-key' } })
      .reply(200, { data: [{ id: 'my-llm' }, { id: 'my-embedding' }] });

    expect(await openaiCompatible.listModels(credential(), fetch)).toEqual([
      { id: 'my-llm', kind: 'chat' },
      { id: 'my-embedding', kind: 'embedding' },
    ]);
  });

  it('works without a key', async () => {
    agent()
      .get('http://localhost:1234')
      .intercept({ path: '/v1/models' })
      .reply(200, { data: [{ id: 'my-llm' }] });

    expect(await openaiCompatible.listModels(credential({ apiKey: null }), fetch)).toEqual([
      { id: 'my-llm', kind: 'chat' },
    ]);
  });

  it('sends the Azure OpenAI v1 deployment name through a fake chat-completions transport', async () => {
    let requestUrl: string | undefined;
    let requestHeaders: Headers | undefined;
    let requestBody: Record<string, unknown> | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requestUrl = request.url;
      requestHeaders = request.headers;
      requestBody = JSON.parse(await request.clone().text()) as Record<string, unknown>;

      return Response.json({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: 1,
        model: 'my-azure-deployment',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    };
    const model = openaiCompatible.createLanguageModel(
      credential({
        baseUrl: 'https://example.openai.azure.com/openai/v1/',
        apiKey: 'test-key',
      }),
      'my-azure-deployment',
      fetchImpl,
    );

    const result = await generateText({ model, prompt: 'hi', maxRetries: 0 });

    expect(result.text).toBe('hello');
    expect(requestUrl).toBe('https://example.openai.azure.com/openai/v1/chat/completions');
    expect(requestHeaders?.get('authorization')).toBe('Bearer test-key');
    expect(requestBody).toMatchObject({
      model: 'my-azure-deployment',
      messages: [{ role: 'user', content: 'hi' }],
    });
  });

  it('supports embeddings', () => {
    expect(typeof openaiCompatible.createEmbeddingModel).toBe('function');
  });
});
