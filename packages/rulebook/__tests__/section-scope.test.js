// A section may say where it applies (`applies`) apart from what it asks (`when` and `why`). A section out of scope
// isn't asked: its `when` isn't evaluated, and the trace names it in `notApplicable`, so `whenFalse` holds only the
// questions asked.
import { describe, expect, test } from 'vitest';
import { Agent } from '@belaykit/core';
import { Rulebook } from '../index.js';

const TAG_QUESTION = 'Does the ticket carry the site test tag?';
const PRIORITY_QUESTION = 'Is the ticket marked urgent?';

const conclude = {
  writes: ['outcome'],
  params: { type: 'object', properties: { outcome: { type: 'string' } }, additionalProperties: false },
  run: async (ws, { params }) => { ws.outcome = params.outcome; },
};
const registry = { producers: {}, actions: { conclude }, initialKeys: ['ticket'] };

const LOCAL = `
version: 1
outputs: [outcome]
sections:
  - name: site_a_test
    why: ${TAG_QUESTION}
    applies: ws.ticket.site == "a"
    when: ws.ticket.tagged == true
    rules:
      - id: test_ticket
        when: "true"
        then: { action: conclude, outcome: ignore }
  - name: every_site
    why: ${PRIORITY_QUESTION}
    when: ws.ticket.urgent == true
    rules:
      - id: urgent
        when: "true"
        then: { action: conclude, outcome: page }
  - name: standard
    when: "true"
    rules:
      - id: queue
        when: "true"
        then: { action: conclude, outcome: queue }
`;

const ALL_SCOPE = `
version: 1
outputs: [outcome]
sections:
  - name: hardware_on_floor_one
    applies: ws.ticket.kind == "hardware" && has(ws.ticket.area) && ws.ticket.area.floor == 1
    when: "true"
    rules:
      - id: floor_one_desk
        when: ws.ticket.area.desk == "front"
        then: { action: conclude, outcome: front_desk }
        why: Was it raised at the front desk?
      - id: floor_one_other
        when: "true"
        then: { action: conclude, outcome: floor_queue }
  - name: standard
    when: "true"
    rules:
      - id: queue
        when: "true"
        then: { action: conclude, outcome: queue }
`;

const local = Rulebook.fromText(LOCAL, registry);
const allScope = Rulebook.fromText(ALL_SCOPE, registry);

describe("a section's applies", () => {
  test('loads, and rulebook.sections gives it as written, or null for a section without one', () => {
    expect(local.sections.map(({ name, applies }) => [name, applies])).toStrictEqual([
      ['site_a_test', 'ws.ticket.site == "a"'],
      ['every_site', null],
      ['standard', null],
    ]);
  });

  test('a section out of scope is named apart; whenFalse holds only the questions asked', async () => {
    const decision = await local.decide({ ticket: { site: 'b', tagged: true, urgent: false } });

    expect(decision.outputs).toStrictEqual({ outcome: 'queue' });
    expect(decision.trace[0].set).toBe('standard');
    expect(decision.trace[0].detail).toStrictEqual({
      notApplicable: ['site_a_test'],
      whenFalse: [{ section: 'every_site', why: PRIORITY_QUESTION }],
    });
  });

  test('in scope and false, a section is asked and answered no, and notApplicable is left out', async () => {
    const decision = await local.decide({ ticket: { site: 'a', tagged: false, urgent: false } });

    expect(decision.trace[0].detail).toStrictEqual({
      whenFalse: [{ section: 'site_a_test', why: TAG_QUESTION }, { section: 'every_site', why: PRIORITY_QUESTION }],
    });
  });

  test('each list keeps the rulebook\'s order, however the two interleave', async () => {
    const rules = Rulebook.fromText(`
version: 1
outputs: [outcome]
sections:
  - name: first_site_a
    applies: ws.ticket.site == "a"
    when: "true"
    rules:
      - when: "true"
        then: { action: conclude, outcome: a }
  - name: urgent
    when: ws.ticket.urgent == true
    rules:
      - when: "true"
        then: { action: conclude, outcome: page }
  - name: then_site_c
    applies: ws.ticket.site == "c"
    when: "true"
    rules:
      - when: "true"
        then: { action: conclude, outcome: c }
  - name: late
    when: ws.ticket.late == true
    rules:
      - when: "true"
        then: { action: conclude, outcome: later }
  - name: standard
    when: "true"
    rules:
      - when: "true"
        then: { action: conclude, outcome: queue }
`, registry);
    const decision = await rules.decide({ ticket: { site: 'b', urgent: false, late: false } });

    expect(decision.trace[0].detail).toStrictEqual({
      notApplicable: ['first_site_a', 'then_site_c'],
      whenFalse: [{ section: 'urgent' }, { section: 'late' }],
    });
  });

  test('in scope and true, a section claims', async () => {
    const decision = await local.decide({ ticket: { site: 'a', tagged: true } });

    expect(decision.outputs).toStrictEqual({ outcome: 'ignore' });
    expect(decision.trace[0]).toMatchObject({ set: 'site_a_test', why: TAG_QUESTION });
    expect(decision.trace[0].detail).toStrictEqual({ whenFalse: [] });
  });

  test('a section that is all scope claims in scope, and its rule asks the question', async () => {
    const inScope = await allScope.decide({ ticket: { kind: 'hardware', area: { floor: 1, desk: 'front' } } });
    const outOfScope = await allScope.decide({ ticket: { kind: 'hardware', area: { floor: 2, desk: 'front' } } });

    expect(inScope.outputs).toStrictEqual({ outcome: 'front_desk' });
    expect(inScope.trace[0].evaluated[0]).toStrictEqual({ choice: 'floor_one_desk', matched: true, why: 'Was it raised at the front desk?' });
    expect(outOfScope.outputs).toStrictEqual({ outcome: 'queue' });
    expect(outOfScope.trace[0].detail).toStrictEqual({ notApplicable: ['hardware_on_floor_one'], whenFalse: [] });
  });
});

describe('scope protects the question', () => {
  test("out of scope, a section's when isn't evaluated, so a field only in-scope cases have can't fail the run", async () => {
    const rules = Rulebook.fromText(`
version: 1
outputs: [outcome]
sections:
  - name: by_area
    applies: has(ws.ticket.area)
    when: ws.ticket.area.floor == 1
    rules:
      - id: floor_one
        when: "true"
        then: { action: conclude, outcome: floor_one }
  - name: standard
    when: "true"
    rules:
      - id: queue
        when: "true"
        then: { action: conclude, outcome: queue }
`, registry);
    const decision = await rules.decide({ ticket: { kind: 'software' } });

    expect(decision.status).toBe('completed');
    expect(decision.trace[0].detail).toStrictEqual({ notApplicable: ['by_area'], whenFalse: [] });
  });

  test('an applies that throws fails the run, naming the section: an error is never "out of scope"', async () => {
    const rules = Rulebook.fromText(LOCAL.replace('applies: ws.ticket.site == "a"', 'applies: ws.ticket.area.floor == 1'), registry);
    const decision = await rules.decide({ ticket: { site: 'a' } });

    expect(decision.status).toBe('failed');
    expect(decision.error).toBe('iteration 1 choiceProvider failed: section "site_a_test" applies failed: No such key: area');
  });

  test('an applies that is not a boolean when it runs fails the run, naming the section', async () => {
    const rules = Rulebook.fromText(LOCAL.replace('applies: ws.ticket.site == "a"', 'applies: ws.ticket.site'), registry);
    const decision = await rules.decide({ ticket: { site: 'a' } });

    expect(decision.status).toBe('failed');
    expect(decision.error).toBe('iteration 1 choiceProvider failed: section "site_a_test" applies failed: applies evaluated to string, expected a boolean');
  });
});

describe('an iteration no section claims', () => {
  const unclaimed = { ticket: { site: 'b', urgent: false } };
  const noStandard = LOCAL.slice(0, LOCAL.indexOf('  - name: standard'));

  test("decide's no section entry splits the sections the same way, and its message says which was out of scope", async () => {
    const decision = await Rulebook.fromText(noStandard, registry).decide(unclaimed);

    expect(decision.status).toBe('no_match');
    expect(decision.trace[0]).toMatchObject({ set: 'no section' });
    expect(decision.trace[0].detail).toStrictEqual({ notApplicable: ['site_a_test'], whenFalse: [{ section: 'every_site', why: PRIORITY_QUESTION }] });
    expect(decision.error).toBe('decide: no section decided; unset outputs: outcome; sections: site_a_test (not applicable), every_site (when false)');
  });

  test("with onUnclaimed: 'no_match', an agent's trace says the same", async () => {
    const rules = Rulebook.fromText(noStandard, registry);
    const outcome = await new Agent({
      initializer: () => rules.initialize(unclaimed),
      choiceProvider: rules.provider(undefined, { onUnclaimed: 'no_match' }),
      finishChecker: (ws) => Object.hasOwn(ws, 'outcome'),
    }).run();

    expect(outcome.status).toBe('no_match');
    expect(outcome.trace.at(-1).detail).toStrictEqual({ notApplicable: ['site_a_test'], whenFalse: [{ section: 'every_site', why: PRIORITY_QUESTION }] });
  });
});

describe('mistakes in applies', () => {
  test('a non-string, a non-boolean and an unknown field are each reported, none hiding another or an unknown action', () => {
    const shaped = {
      ...registry,
      shapes: { ticket: { type: 'object', properties: { site: { type: 'string' }, tagged: { type: 'boolean' }, urgent: { type: 'boolean' } }, additionalProperties: false } },
    };
    const text = LOCAL
      .replace('applies: ws.ticket.site == "a"', 'applies: 5')
      .replace('action: conclude, outcome: page', 'action: concluded')
      .replace('  - name: standard\n    when: "true"', '  - name: standard\n    applies: \'"yes"\'\n    when: "true"')
      .replace('    when: ws.ticket.urgent == true', '    applies: ws.ticket.region == "eu"\n    when: ws.ticket.urgent == true');

    const problems = Rulebook.check(text, shaped);

    expect(problems).toStrictEqual([
      'section "site_a_test" applies: must be a string',
      'section "every_site" rule 1 (urgent): unknown action "concluded"',
      'section "every_site" applies: unknown field "region" on ws.ticket',
      'section "standard" applies: has type string, expected bool',
    ]);
  });

  test('a macro call in applies runs as its expansion, and the section shows the call as written', async () => {
    const rules = Rulebook.fromText(LOCAL.replace('version: 1\n', 'version: 1\nimports: [sites.macros.yaml]\n').replace('applies: ws.ticket.site == "a"', 'applies: isSiteA()'), registry, {
      imports: { 'sites.macros.yaml': 'version: 1\nmacros:\n  isSiteA:\n    params: []\n    body: ws.ticket.site == "a"\n    description: The ticket comes from site a.\n' },
    });
    const inScope = await rules.decide({ ticket: { site: 'a', tagged: true } });
    const outOfScope = await rules.decide({ ticket: { site: 'b', tagged: true, urgent: false } });

    expect(rules.sections[0].applies).toBe('isSiteA()');
    expect(inScope.outputs).toStrictEqual({ outcome: 'ignore' });
    expect(outOfScope.outputs).toStrictEqual({ outcome: 'queue' });
    expect(outOfScope.trace[0].detail.notApplicable).toStrictEqual(['site_a_test']);
  });
});
