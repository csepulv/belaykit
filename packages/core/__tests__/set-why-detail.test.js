import { describe, expect, test } from 'vitest';
import { Agent } from '../decider.js';

// A choice set may explain itself: its `why` and `detail` are kept in its trace entry, as given.
const matches = async () => ({ matched: true });
const finish = async (ws) => { ws.done = true; };

const runSet = (choiceSet, options = {}) => new Agent({
  initializer: () => ({ done: false }),
  finishChecker: async (ws) => ws.done,
  choiceProvider: async () => choiceSet,
}, { maxIterations: 1, ...options }).run({});

const triage = (choices) => ({ name: 'triage', why: 'Is it urgent?', detail: { source: 'inbox' }, mode: 'first', choices });

describe("a choice set's why and detail", () => {
  test('are kept in its trace entry', async () => {
    const outcome = await runSet(triage([{ name: 'urgent', criteria: matches, actions: [finish] }]));

    expect(outcome.status).toBe('completed');
    expect(outcome.trace).toStrictEqual([{
      iteration: 1,
      set: 'triage',
      why: 'Is it urgent?',
      detail: { source: 'inbox' },
      mode: 'first',
      fired: ['urgent'],
      evaluated: [{ choice: 'urgent', matched: true }],
      unevaluated: [],
      executed: [{ choice: 'urgent', action: 0 }],
    }]);
  });

  test('reach a tracer in the entry it receives', async () => {
    const received = [];
    await runSet(triage([{ name: 'urgent', criteria: matches, actions: [finish] }]), {
      tracer: (entry) => { received.push({ why: entry.why, detail: entry.detail }); return entry; },
    });

    expect(received).toStrictEqual([{ why: 'Is it urgent?', detail: { source: 'inbox' } }]);
  });

  test('stay on the partial entry of an iteration whose criterion throws', async () => {
    const outcome = await runSet(triage([{ name: 'urgent', criteria: async () => { throw new Error('lookup down'); }, actions: [] }]));

    expect(outcome.status).toBe('failed');
    expect(outcome.trace[0]).toMatchObject({ set: 'triage', why: 'Is it urgent?', detail: { source: 'inbox' }, failed: true });
  });

  test('a set without them gives the entry it gave before', async () => {
    const outcome = await runSet({ name: 'plain', mode: 'first', choices: [{ name: 'take', criteria: matches, actions: [finish] }] });

    expect(outcome.trace).toStrictEqual([{
      iteration: 1,
      set: 'plain',
      mode: 'first',
      fired: ['take'],
      evaluated: [{ choice: 'take', matched: true }],
      unevaluated: [],
      executed: [{ choice: 'take', action: 0 }],
    }]);
  });
});
