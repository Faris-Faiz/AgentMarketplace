import { randomUUID } from 'node:crypto';
import { Agent } from '@earendil-works/pi-agent-core';
import { createModels, createProvider, envApiKeyAuth } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

export type Write = (instructions: string, input: object) => Promise<string>;

export function createWriter(modelId: 'glm-5.3-flash' | 'glm-5.3' = 'glm-5.3-flash'): Write {
  if (!process.env.OPENCODE_GO_API_KEY) throw new Error('Set OPENCODE_GO_API_KEY');
  const models = createModels();
  const baseUrl = 'https://opencode.ai/inference/go/openai/v1';
  models.setProvider(createProvider({
    id: 'opencode-go',
    name: 'OpenCode Go',
    baseUrl,
    auth: { apiKey: envApiKeyAuth('OpenCode Go', ['OPENCODE_GO_API_KEY']) },
    api: openAICompletionsApi(),
    models: [{
      id: modelId, name: modelId, api: 'openai-completions',
      provider: 'opencode-go', baseUrl, reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768, maxTokens: 1024,
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
    }],
  }));
  const model = models.getModel('opencode-go', modelId);
  if (!model) throw new Error('OpenCode Go model unavailable');
  return async (instructions, input) => {
    const agent = new Agent({
      initialState: { model: { ...model, headers: { 'x-opencode-session': randomUUID() } }, systemPrompt: instructions },
      streamFn: models.streamSimple.bind(models),
    });
    const timeout = setTimeout(() => agent.abort(), 35_000);
    try {
      await agent.prompt(JSON.stringify(input));
      const answer = agent.state.messages.at(-1);
      if (answer?.role !== 'assistant') throw new Error('No assistant response');
      if (answer.stopReason === 'error' || answer.stopReason === 'aborted') {
        const status = answer.errorMessage?.match(/\b(?:400|401|403|404|429|500|502|503)\b/)?.[0];
        throw new Error(`OpenCode Go request failed${status ? ' (HTTP ' + status + ')' : ''}`);
      }
      const content = answer.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim();
      if (!content) throw new Error('GLM returned no usable text');
      return content;
    } finally { clearTimeout(timeout); }
  };
}
