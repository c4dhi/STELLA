import { jest } from '@jest/globals';
let n = 0;
jest.mock('uuid', () => ({ v4: () => `id-${++n}` }));
jest.mock('openai', () => ({ __esModule: true, default: class {} }));

import { ConfigService } from '@nestjs/config';
import { PlanGeneratorService } from './plan-generator.service.js';

describe('PlanGeneratorService — plans end after the last state (#452)', () => {
  const service = new PlanGeneratorService({ get: () => undefined } as unknown as ConfigService);
  const normalize = (states: any[]) =>
    (service as any).validateAndNormalizeResponse({ content: { states } }).content.states;

  const task = [{ id: 't', description: 'd', deliverables: [] }];

  it('routes the last state to the end of the conversation', () => {
    const [first, last] = normalize([
      { id: 'a', title: 'A', type: 'strict', tasks: task },
      { id: 'b', title: 'B', type: 'strict', tasks: task },
    ]);
    expect(first.transitions[0].target_state_id).toBe(last.id);
    expect(last.transitions).toEqual([
      { target_state_id: '__end__', condition_type: 'all_tasks_complete', priority: 1 },
    ]);
  });

  it('ends a last goal state on goal_achieved', () => {
    const [, last] = normalize([
      { id: 'a', title: 'A', type: 'strict', tasks: task },
      { id: 'b', title: 'B', type: 'goal', tasks: [] },
    ]);
    expect(last.transitions[0]).toMatchObject({ target_state_id: '__end__', condition_type: 'goal_achieved' });
  });

  it('keeps an end transition the model wrote and does not remap it', () => {
    const [state] = normalize([
      { id: 'a', title: 'A', type: 'strict', tasks: task, transitions: [{ target_state_id: '__end__', condition_type: 'all_tasks_complete', priority: 1 }] },
    ]);
    expect(state.transitions).toHaveLength(1);
    expect(state.transitions[0].target_state_id).toBe('__end__');
  });

  it('maps the model\'s initial_state_id to the new state id', () => {
    const content = (service as any).validateAndNormalizeResponse({
      content: {
        initial_state_id: 'b',
        states: [
          { id: 'a', title: 'A', type: 'strict', tasks: task },
          { id: 'b', title: 'B', type: 'strict', tasks: task },
        ],
      },
    }).content;
    expect(content.initial_state_id).toBe(content.states[1].id);
  });

  it('falls back to the first state when initial_state_id names no state', () => {
    const content = (service as any).validateAndNormalizeResponse({
      content: {
        initial_state_id: 'state_name',
        states: [
          { id: 'a', title: 'A', type: 'strict', tasks: task },
          { id: 'b', title: 'B', type: 'strict', tasks: task },
        ],
      },
    }).content;
    expect(content.initial_state_id).toBe(content.states[0].id);
  });

  it('tells the model about the end transition', () => {
    const prompt: string = (service as any).buildSystemPrompt();
    expect(prompt).toContain('"__end__"');
    expect(prompt.match(/"target_state_id": "__end__"/g)!.length).toBeGreaterThanOrEqual(3);
  });
});

describe('PlanGeneratorService — which language model', () => {
  const answer = { choices: [{ message: { content: '{"content":{"states":[]}}' } }] };
  const request = async (env: Record<string, string>) => {
    const service = new PlanGeneratorService({ get: (k: string) => env[k] } as unknown as ConfigService);
    const create = jest.fn(async (_body: any) => answer);
    (service as any).openai.chat = { completions: { create } };
    (service as any).validateAndNormalizeResponse = (r: unknown) => r;
    await service.generate({ prompt: 'a plan' } as any);
    return create.mock.calls[0][0];
  };

  it('is gpt-4o at OpenAI by default', async () => {
    const body = await request({ OPENAI_PLAN_GENERATOR_API_KEY: 'k' });
    expect(body).toMatchObject({ model: 'gpt-4o', max_tokens: 4000 });
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('is the custom server when one is configured', async () => {
    expect(await request({
      LLM_PROVIDER: 'custom', CUSTOM_LLM_BASE_URL: 'http://llm/v1', CUSTOM_LLM_MODEL: 'm',
      CUSTOM_LLM_REASONING_EFFORT: 'low', CUSTOM_LLM_EXTRA_TOKENS: '1000',
    })).toMatchObject({ model: 'm', max_tokens: 5000, reasoning_effort: 'low' });
  });

  it('is off, not fatal, when the custom server is half configured', () => {
    const service = new PlanGeneratorService({ get: (k: string) => ({ LLM_PROVIDER: 'custom' } as any)[k] } as unknown as ConfigService);
    expect((service as any).openai).toBeNull();
  });
});
