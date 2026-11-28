// A section may say what it asks (`why`), and every trace entry a rulebook gives records the sections
// whose `when` was false before the one that claimed the iteration, each with its question, so a
// stored trace can be read without the files it ran under.
import { describe, expect, test } from 'vitest';
import { Agent, chain } from '@belaykit/core';
import { Rulebook } from '../index.js';

const CONTRACT_QUESTION = 'Is the customer on a support contract?';
const REPEAT_QUESTION = 'Was the issue reported before?';

const registry = {
  producers: {
    load_history: { writes: ['history'], run: async (ws, deps) => deps.history },
    load_facts: { writes: ['facts'], run: async () => ({ seen: true }) },
  },
  actions: {
    conclude: {
      writes: ['outcome'],
      params: { type: 'object', properties: { outcome: { type: 'string' } }, additionalProperties: false },
      run: async (ws, { params }) => { ws.outcome = params.outcome; },
    },
  },
  initialKeys: ['ticket'],
};

const TRIAGE = `
version: 1
outputs: [outcome]
sections:
  - name: contract
    why: ${CONTRACT_QUESTION}
    when: ws.ticket.contract == true
    rules:
      - id: contract_customer
        when: "true"
        then: { action: conclude, outcome: priority }
  - name: repeat
    why: ${REPEAT_QUESTION}
    when: ws.ticket.repeat == true
    rules:
      - id: known_issue
        when: "true"
        then: { action: conclude, outcome: known }
  - name: standard
    when: "true"
    needs: { history: load_history }
    rules:
      - id: self_serve
        when: ws.history.self_serve == true
        then: { action: conclude, outcome: self_serve_reply }
      - id: needs_agent
        when: "true"
        then: { action: conclude, outcome: review }
`;

const LOCAL = `
version: 1
outputs: [outcome]
sections:
  - name: internal_team
    why: Is the ticket from an internal team?
    when: ws.ticket.internal == true
    rules:
      - id: internal
        when: "true"
        then: { action: conclude, outcome: known }
  - name: after_hours
    when: ws.ticket.late == true
    rules:
      - id: late
        when: "true"
        then: { action: conclude, outcome: known }
`;

const GATHER_ONLY = `
version: 1
outputs: [outcome]
sections:
  - name: first
    why: Is it already known?
    when: ws.ticket.known == true
    rules:
      - id: known
        when: "true"
        then: { action: conclude, outcome: known }
  - name: gather_only
    why: What else is there to know?
    when: "true"
    needs: { facts: load_facts }
`;

const ticket = Rulebook.fromText(TRIAGE, registry);
const local = Rulebook.fromText(LOCAL, registry);
const gatherOnly = Rulebook.fromText(GATHER_ONLY, registry);

const CONTRACT = { section: 'contract', why: CONTRACT_QUESTION };
const REPEAT = { section: 'repeat', why: REPEAT_QUESTION };
const LOCAL_SECTIONS = [{ section: 'internal_team', why: 'Is the ticket from an internal team?' }, { section: 'after_hours' }];

describe("a section's why", () => {
  test('loads, and rulebook.sections gives it, or null for a section without one', () => {
    expect(ticket.sections.map(({ name, why }) => [name, why])).toStrictEqual([
      ['contract', CONTRACT_QUESTION],
      ['repeat', REPEAT_QUESTION],
      ['standard', null],
    ]);
  });

  test("a why that isn't a string is a problem reported beside the file's other mistakes", () => {
    const text = TRIAGE.replace(`why: ${REPEAT_QUESTION}`, 'why: 5').replace('action: conclude, outcome: priority', 'action: concluded');
    expect(Rulebook.check(text, registry)).toStrictEqual([
      'section "contract" rule 1 (contract_customer): unknown action "concluded"',
      'section "repeat" why: must be a string',
    ]);
  });
});

describe('the sections a decision passed over, in its trace', () => {
  test('the deciding entry lists each section whose when was false, with its question, and a gathering entry the same', async () => {
    const decision = await ticket.decide({ ticket: { contract: false, repeat: false } }, { deps: { history: { self_serve: true } } });

    expect(decision.outputs).toStrictEqual({ outcome: 'self_serve_reply' });
    expect(decision.trace.map(({ set, fired, detail }) => ({ set, fired, detail }))).toStrictEqual([
      { set: 'standard', fired: ['gather history'], detail: { whenFalse: [CONTRACT, REPEAT] } },
      { set: 'standard', fired: ['self_serve'], detail: { whenFalse: [CONTRACT, REPEAT] } },
    ]);
    expect(decision.trace.every((entry) => !Object.hasOwn(entry, 'why'))).toBe(true);
  });

  test("the claiming section's question is in its entry, beside those passed over", async () => {
    const decision = await ticket.decide({ ticket: { contract: false, repeat: true } });

    expect(decision.outputs).toStrictEqual({ outcome: 'known' });
    expect(decision.trace).toHaveLength(1);
    expect(decision.trace[0]).toMatchObject({ set: 'repeat', why: REPEAT_QUESTION, fired: ['known_issue'] });
    expect(decision.trace[0].detail).toStrictEqual({ whenFalse: [CONTRACT] });
  });

  test('when the first section claims, the list is empty, not left out', async () => {
    const decision = await ticket.decide({ ticket: { contract: true } });

    expect(decision.trace[0]).toMatchObject({ set: 'contract', why: CONTRACT_QUESTION });
    expect(decision.trace[0].detail).toStrictEqual({ whenFalse: [] });
  });

  test('a decision no section applies to lists every section', async () => {
    const decision = await local.decide({ ticket: { internal: false, late: false } });

    expect(decision.status).toBe('no_match');
    expect(decision.trace).toHaveLength(1);
    expect(decision.trace[0]).toMatchObject({ set: 'no section', fired: [] });
    expect(decision.trace[0].detail).toStrictEqual({ whenFalse: LOCAL_SECTIONS });
  });

  test('a gather-only section with nothing left is named for itself, with the sections above it', async () => {
    const decision = await gatherOnly.decide({ ticket: { known: false } });

    expect(decision.status).toBe('no_match');
    expect(decision.trace.map(({ set, why, fired, detail }) => ({ set, why, fired, detail }))).toStrictEqual([
      { set: 'gather_only', why: 'What else is there to know?', fired: ['gather facts'], detail: { whenFalse: [{ section: 'first', why: 'Is it already known?' }] } },
      { set: 'gather_only', why: 'What else is there to know?', fired: [], detail: { whenFalse: [{ section: 'first', why: 'Is it already known?' }] } },
    ]);
    expect(decision.error).toMatch(/gather_only \(when true, nothing left to gather\)/);
  });
});

describe('rules.provider, onUnclaimed', () => {
  const finishChecker = (ws) => Object.hasOwn(ws, 'outcome');
  const runAgent = (choiceProvider, initial) => new Agent({ initializer: () => local.initialize(initial), choiceProvider, finishChecker }).run();
  const unclaimed = { ticket: { internal: false, late: false } };
  const code = async (ws) => ({ name: 'code', mode: 'first', choices: [{ name: 'by_code', criteria: async () => ({ matched: true }), actions: [async () => { ws.outcome = 'by_code'; }] }] });
  const nothing = async () => null;

  test('by default, a rulebook alone that nothing claims fails the run, as before', async () => {
    const outcome = await runAgent(local.provider(), unclaimed);

    expect(outcome.status).toBe('failed');
    expect(outcome.error.message).toMatch(/returned no choice set/);
  });

  test("with 'no_match', a rulebook alone ends no_match and records every section", async () => {
    const outcome = await runAgent(local.provider(undefined, { onUnclaimed: 'no_match' }), unclaimed);

    expect(outcome.status).toBe('no_match');
    expect(outcome.trace.at(-1)).toMatchObject({ set: 'no section', fired: [] });
    expect(outcome.trace.at(-1).detail).toStrictEqual({ whenFalse: LOCAL_SECTIONS });
  });

  test("with 'no_match', a rulebook last in a chain does the same", async () => {
    const outcome = await runAgent(chain([nothing, local.provider(undefined, { onUnclaimed: 'no_match' })]), unclaimed);

    expect(outcome.status).toBe('no_match');
    expect(outcome.trace.at(-1).detail).toStrictEqual({ whenFalse: LOCAL_SECTIONS });
  });

  test("'next', the default, hands the iteration to the code after it in a chain", async () => {
    for (const provider of [local.provider(), local.provider(undefined, { onUnclaimed: 'next' })]) {
      const outcome = await runAgent(chain([provider, code]), unclaimed);
      expect(outcome.status).toBe('completed');
      expect(outcome.trace.map(({ set }) => set)).toStrictEqual(['code']);
    }
  });

  test("with 'no_match', a gather-only section with nothing left is named for itself", async () => {
    const outcome = await new Agent({
      initializer: () => gatherOnly.initialize({ ticket: { known: false } }),
      choiceProvider: gatherOnly.provider(undefined, { onUnclaimed: 'no_match' }),
      finishChecker,
    }).run();

    expect(outcome.status).toBe('no_match');
    expect(outcome.trace.map(({ set, fired }) => [set, fired])).toStrictEqual([['gather_only', ['gather facts']], ['gather_only', []]]);
    expect(outcome.trace.at(-1).detail).toStrictEqual({ whenFalse: [{ section: 'first', why: 'Is it already known?' }] });
  });

  test.each([
    ['an unknown value', { onUnclaimed: 'end' }, 'rulebook.provider: onUnclaimed must be "next" or "no_match", got "end"'],
    ['an unknown option', { onUnclamed: 'no_match' }, 'rulebook.provider: unknown option "onUnclamed" (options: onUnclaimed)'],
    ['options that are not an object', 'no_match', 'rulebook.provider: options must be a plain object, got "no_match"'],
    ['a Map of options', new Map([['onUnclaimed', 'no_match']]), 'rulebook.provider: options must be a plain object'],
    ['options that inherit their keys', Object.create({ onUnclaimed: 'no_match' }), 'rulebook.provider: options must be a plain object'],
  ])('%s is refused', (_label, options, message) => {
    expect(() => local.provider(undefined, options)).toThrow(new TypeError(message));
  });
});
