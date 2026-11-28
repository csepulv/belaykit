// A loaded rulebook as a BelayKit ChoiceProvider; compose it with hand-coded providers
// via BelayKit's chain(). The rulebook declares what the provider returns; the Decider
// executes it.
//
// Presence model (since 0.2): a key a section declares in `needs` is gathered when it is
// present in the working set. A producer may return null ("looked, found nothing"), which is a
// value and counts as gathered; it may not return undefined, which would read as absent.
// BelayKit assumes no terminal field: an agent initializes whatever it finishes on, like any
// other key.
import { always } from '@belaykit/core';
import { kindOfValue, matchesIn } from './plain-data.js';
import { parseTemplate } from './templates.js';

const UNREADABLE = 'which CEL can\'t read (keep the working set to plain data: objects, lists, strings, numbers, booleans, null, Map, Set, Date)';
const SHOWN = 3;

// cel-js's message, first line only (it adds an excerpt of the source after it). For a value it can't read, cel-js
// names only its type ("Unsupported type: Clients"), so the message says where values of that type are (since 0.4):
// every one, since which one CEL reached isn't known; a binding (a selected item) first, since the rule reads it.
// cel-js says `object` for a map whose own `constructor` key isn't a class, which names no type to look for.
function celMessage(error, variables) {
  const message = error.message.split('\n')[0];
  if (error.code !== 'unsupported_type') return message;
  const type = message.slice(message.indexOf(': ') + 2);
  if (type === 'object') return message;
  const isUnreadable = (value) => (value !== null && typeof value === 'object' ? value.constructor?.name === type : typeof value === type);
  const names = [...Object.keys(variables).filter((name) => name !== 'ws'), 'ws'];
  let found;
  try {
    found = names.flatMap((name) => matchesIn(variables[name], name, isUnreadable, SHOWN + 1));
  } catch {
    return message; // a getter in ws threw while looking; cel-js's own message still says what failed
  }
  const distinct = found.filter((match, index) => found.findIndex(({ value }) => value === match.value) === index);
  if (distinct.length === 0) return message;
  const [first] = distinct;
  if (distinct.length === 1) return `${first.path} is ${kindOfValue(first.value)}, ${UNREADABLE}`;
  const paths = distinct.slice(0, SHOWN).map(({ path }) => path).join(', ') + (distinct.length > SHOWN ? ', …' : '');
  return `${paths} are each ${kindOfValue(first.value)} (CEL reached one of them), ${UNREADABLE}`;
}

// Present as cel-js's has() reads it: an own key, not holding undefined. The one test of "gathered".
export const isPresent = (ws, key) => Object.hasOwn(ws, key) && ws[key] !== undefined;

// A needs key already present would count as gathered, so its producer would never run.
export function initialWorkingSet(loaded, initial = {}) {
  const present = loaded.declaredKeys.find((key) => isPresent(initial, key));
  if (present !== undefined) throw new TypeError(`initialize: "${present}" is a needs key; its producer sets it`);
  return { ...initial };
}

// `aroundRuleAction(rule, ws, run)` wraps each rule's action, for `decide` (decide.js); `rule` is
// `{ section, rule }` as the trace names them. Gathering isn't a rule, so it isn't wrapped.
// `onClaim(section)` hears which section claimed each iteration (null for none), so `decide` can say so without
// evaluating a `when` again after the run. `onUnclaimed` is `rules.provider`'s option: with `'no_match'`, an
// iteration no section offers a choice for gets an empty set rather than `null`, so it is recorded.
//
// Every set says, for the trace (since 0.5), the claiming section's `why` and the sections before it: those out of
// scope (`applies` false) by name, and those asked and answered no (`when` false) with their `why`. The search stops
// at the first section that applies and whose `when` holds, and an `applies` or `when` that throws fails the run.
// `onClaim(section, notApplicable)` hears the out-of-scope sections too.
export function rulebookProvider(loaded, registry, deps = {}, {
  aroundRuleAction = (_rule, _ws, run) => run(), onClaim = () => {}, onUnclaimed = 'next',
} = {}) {
  // A non-boolean result is an authoring error, never a "no match": it fails the run. `what` names the expression.
  const holds = (expression, variables, environment = loaded.env, what = 'when') => {
    let result;
    try {
      result = environment.evaluate(expression, variables);
    } catch (error) {
      throw new Error(celMessage(error, variables), { cause: error });
    }
    if (typeof result !== 'boolean') throw new TypeError(`${what} evaluated to ${celTypeOf(result)}, expected a boolean`);
    return result;
  };
  // The action's guard comes first (since 0.2): when it's false the rule doesn't match, and its
  // `when` and selection aren't evaluated, so a guard such as has(ws.x) protects them.
  const matchRule = (rule, current) => {
    if (!guardHolds(rule.action, loaded.guards.get(rule.action), current, loaded.env)) return { matched: false, detail: { guard: false } };
    return rule.selectFirst ? selectFirstMatch(rule, current, holds) : { matched: holds(rule.when, { ws: current }) };
  };

  return async (ws) => {
    const asked = askSections(loaded.sections, ws, holds);
    const section = asked.claiming;
    onClaim(section, asked.notApplicable);
    const explained = explainedSet(section, asked);
    const nothingOffered = () => (onUnclaimed === 'no_match' ? { ...explained, mode: 'first', choices: [] } : null);
    if (!section) return nothingOffered();

    const missing = Object.entries(section.needs).filter(([key]) => !isPresent(ws, key));
    if (missing.length > 0) {
      return { ...explained, mode: 'all', choices: missing.map(([key, producer]) => gatherChoice(key, producer, registry.producers[producer], deps)) };
    }
    // A gather-only section claims the working set only while it is gathering.
    if (section.rules.length === 0) return nothingOffered();
    return {
      ...explained,
      mode: section.hitPolicy.toLowerCase(),
      choices: section.rules.map((rule) => ({
        name: rule.id,
        ...(rule.why !== null && { why: rule.why }),
        criteria: async (current) => matchRule(rule, current),
        actions: [async (current, match) => {
          assertGuardStillHolds(rule.action, loaded.guards.get(rule.action), current, loaded.env);
          return aroundRuleAction({ section: section.name, rule: rule.id }, current, () => registry.actions[rule.action].run(current, {
            params: filledParams(rule, loaded.templated.get(rule.action), { ws: current, ...selectedBinding(match) }, loaded.env),
            deps,
            ...(match.data?.selected && { selected: match.data.selected }),
          }));
        }],
      })),
    };
  };
}

// Each section in order until one claims: its scope first (`applies`), then its question (`when`), so a question out
// of scope isn't asked. Each section before the claiming one was out of scope or answered no.
function askSections(sections, ws, holds) {
  const notApplicable = [];
  const whenFalse = [];
  for (const section of sections) {
    if (!inScope(section, ws, holds)) {
      notApplicable.push(section);
    } else if (holdsIn(section, ws, holds)) {
      return { claiming: section, notApplicable, whenFalse };
    } else {
      whenFalse.push(section);
    }
  }
  return { claiming: null, notApplicable, whenFalse };
}

// The set's name, its section's `why`, and the sections passed over: those out of scope by name, only when there is
// one (a rulebook without `applies` gives the entries it gave before), and those asked, each with its `why`. A stored
// trace can then be read without the files it ran under. `no section` names an iteration none claimed.
const explainedSet = (section, { notApplicable, whenFalse }) => ({
  name: section?.name ?? 'no section',
  ...(section !== null && section.why !== null && { why: section.why }),
  detail: {
    ...(notApplicable.length > 0 && { notApplicable: notApplicable.map(({ name }) => name) }),
    whenFalse: whenFalse.map(({ name, why }) => ({ section: name, ...(why !== null && { why }) })),
  },
});

const selectedBinding = (match) => (match.data?.selected ? { [match.data.selected.name]: match.data.selected.item } : {});

// The rule's params with each templated one filled from the case, just before its action runs,
// frozen like the rule's own (which keep their template text). A placeholder whose value can't
// become text throws, so the run fails naming the rule (the core adds it), the param and the placeholder.
// `templated` is the action's templated params as the loader read them (load.js).
function filledParams(rule, templated = new Set(), variables, rulebookEnv) {
  const toFill = [...templated].filter((param) => Object.hasOwn(rule.params, param));
  if (toFill.length === 0) return rule.params;
  const environment = rule.selectFirst?.env ?? rulebookEnv;
  const filled = { ...rule.params };
  for (const param of toFill) {
    // A placeholder that calls a macro runs its expansion (load.js).
    filled[param] = parseTemplate(rule.params[param]).parts
      .map((part) => ('text' in part ? part.text
        : placeholderText(param, { ...part, expression: rule.placeholders.get(part.expression) ?? part.expression }, environment, variables)))
      .join('');
  }
  return Object.freeze(filled);
}

function placeholderText(param, { expression, source }, environment, variables) {
  const where = `param "${param}" placeholder ${source}`;
  let value;
  try {
    value = environment.evaluate(expression, variables);
  } catch (error) {
    throw new Error(`${where}: ${celMessage(error, variables)}`, { cause: error });
  }
  if (['string', 'number', 'bigint', 'boolean'].includes(typeof value)) return String(value);
  throw new TypeError(`${where}: evaluated to ${kindOf(value)}, expected a string, number or boolean`);
}

// What a value that can't be text is, in CEL's terms where cel-js has a class for it.
const CEL_CLASSES = { UnsignedInt: 'a uint', Date: 'a timestamp', Duration: 'a duration', Type: 'a type', Map: 'a map', Set: 'a Set' };

function kindOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  if (value instanceof Uint8Array) return 'bytes';
  if (typeof value !== 'object') return `a ${typeof value}`;
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return 'a map';
  return CEL_CLASSES[value.constructor?.name] ?? `a ${value.constructor?.name ?? 'object'}`;
}

// The first item, in list order, for which the rule's `when` holds with the item bound.
// The action gets the item and its index; the trace gets the index alone (`detail`).
function selectFirstMatch(rule, ws, holds) {
  const { name, expression, env } = rule.selectFirst;
  let items;
  try {
    items = env.evaluate(expression, { ws });
  } catch (error) {
    throw new Error(`selectFirst: ${celMessage(error, { ws })}`, { cause: error });
  }
  if (!Array.isArray(items)) throw new TypeError(`selectFirst evaluated to ${celTypeOf(items)}, expected a list`);
  const index = items.findIndex((item, position) => holdsFor(item, position));
  function holdsFor(item, position) {
    try {
      return holds(rule.when, { ws, [name]: item }, env);
    } catch (error) {
      throw new Error(`${name} = item ${position}: ${error.message.split('\n')[0]}`, { cause: error });
    }
  }
  if (index === -1) return { matched: false };
  return { matched: true, data: { selected: { name, item: items[index], index } }, detail: { [name]: index } };
}

// An action without a guard always holds. A guard that throws or isn't a boolean fails the run, as a
// `when` does: false is the only "no".
function guardHolds(action, guard, ws, env) {
  if (guard === undefined) return true;
  const where = `action "${action}" guard`;
  let result;
  try {
    result = env.evaluate(guard, { ws });
  } catch (error) {
    throw new Error(`${where}: ${celMessage(error, { ws })}`, { cause: error });
  }
  if (typeof result !== 'boolean') throw new TypeError(`${where}: evaluated to ${celTypeOf(result)}, expected a boolean`);
  return result;
}

// The core selects every rule of an ALL section before any action runs, so an earlier action can make
// a later guard false. Checked again just before the action:
// one that no longer holds fails the run, so a rulebook never runs an action whose guard is false.
// (Skipping instead would leave the rule recorded as fired.)
function assertGuardStillHolds(action, guard, ws, env) {
  if (!guardHolds(action, guard, ws, env)) {
    throw new Error(`action "${action}" guard no longer holds; an earlier action in this iteration changed ws`);
  }
}

// A section without `applies` applies everywhere.
function inScope(section, ws, holds) {
  if (section.applies === null) return true;
  try {
    return holds(section.applies, { ws }, undefined, 'applies');
  } catch (error) {
    throw new Error(`section "${section.name}" applies failed: ${error.message}`, { cause: error });
  }
}

function holdsIn(section, ws, holds) {
  try {
    return holds(section.when, { ws });
  } catch (error) {
    throw new Error(`section "${section.name}" when failed: ${error.message}`, { cause: error });
  }
}

// The CEL name of a value's type, for error messages.
function celTypeOf(value) {
  if (value === null) return 'null';
  if (typeof value === 'bigint') return 'int';
  if (typeof value === 'number') return 'double';
  if (Array.isArray(value)) return 'list';
  if (value instanceof Uint8Array) return 'bytes';
  if (typeof value === 'object') return 'map';
  return typeof value;
}

const gatherChoice = (key, producerName, producer, deps) => ({
  name: `gather ${key}`,
  criteria: always,
  actions: [async (ws) => {
    const value = await producer.run(ws, deps);
    if (value === undefined) throw new TypeError(`producer "${producerName}" returned undefined for "${key}"; return null for found nothing`);
    ws[key] = value;
  }],
});
