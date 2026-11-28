---
title: "@belaykit/rulebook API"
---

# `@belaykit/rulebook` API

Every export of `@belaykit/rulebook`. [Rulebooks](../rulebooks.md) explains the file format and how a rulebook
decides; this page is the reference for the code. The package depends on `ajv`, `yaml`, `@marcbachmann/cel-js` and
`safe-regex2`, and takes `@belaykit/core` as a peer dependency.

```js fragment
import { describeFunctions, loadFixture, Rulebook, schemaVersions, version } from '@belaykit/rulebook';
```

## The rulebook

### `Rulebook`

A rulebook loaded and checked against a registry, which it keeps (a copy of its producers and actions). Only
`Rulebook.load` and `Rulebook.fromText` make one; `new Rulebook()` throws.

#### `Rulebook.load(path, registry)`

```ts
static load(path: string, registry: Registry<any>): Rulebook;
```

Loads and checks a rulebook file: the file's shape, then function names, unregistered producers and actions, each
rule's params against its action's `params`, CEL that fails to compile or calls an unknown function, predicates whose
type is known and isn't `bool`, rules sharing an explicit `id`, `ws` keys nothing declares (`ws.x`, `ws["x"]`, and
literal keys passed to a function with `keyArgs`), fields the registry's `shapes` don't allow, string literals
compared with a field whose shape lists other values (`enum`, `const`), `needs` keys named like
an `Object.prototype` property, `matches` patterns that aren't literals, don't compile, or may backtrack
exponentially, a CEL macro's variable named `belaykit`, a `belaykit.present` path that isn't a string literal, has an empty
key, or reads a field the known keys and shapes don't allow (checked as field access is), templated params (a
placeholder checked like a `when`, a known type that can't become text, a stray or empty brace) and a brace in a param
the action doesn't template, and `selectFirst` bindings: a name that is `ws`, `belaykit`, a CEL reserved word or a
registered function's, a list expression whose type is known and isn't a list, and a binding used outside its rule;
a `FIRST` section with rules that neither ends in a rule with `when: "true"` (without `selectFirst`, on an action
without a `guard`) nor says `exhaustive: false`, and `exhaustive` where it means nothing; `outputs` that no action
writes or that gathering would set (a `needs` key, a producer's `writes`); `evidence` without `outputs`, or naming an
output or a key nothing declares (since 0.4); the `guard` of each action a rule names,
checked like a `when` and reported once per action.
The registry's own problems are listed too: an unknown key (in the registry, on a producer or on an action), a
function that won't register, a `params` or shape schema that won't compile, `templates` that don't name plain-string
params, a `guard` that isn't a string, a shape for a key nothing declares.

Since 0.3, a rulebook's `imports:` names macro files, relative to the rulebook. Each call to a macro is expanded where
it's written, so every check above applies to the expansion. A problem a macro's body has alone is reported once, on
the macro (`macro "x" (<file>): …`); one that comes through a call's arguments is reported at the call
(`… when, in macro "x": …`). A macro nothing calls is still checked for its own name, params, the names it reads and
the macros it calls, but its body isn't compiled against the registry's functions, keys and shapes;
[`Rulebook.checkMacros`](#rulebookcheckmacrostext-registry-options) checks a whole file against them. Refused too:
- a missing or unreadable macro file (with `{ imports }`, one the map doesn't hold, or an absolute path), or a cycle
  of imports;
- a macro name defined in two files, or one that CEL, a registered function, `belaykit`, `cel` or a CEL reserved word
  already has;
- a param whose name a `selectFirst` binding couldn't have, or that the body never uses;
- a body that reads a name besides `ws`, its params and the variables it binds, or macros that call each other in a
  cycle;
- a call with the wrong number of arguments, or written as a method;
- an argument that a variable the body binds would capture;
- an expansion too large to check.

Throws listing every problem, each naming its section and rule (rules count from 1): the file's shape problems alone
if there are any, then everything else. A relative `path` is resolved from the current directory (`process.cwd()`),
not from the calling module. A `path` that isn't a string is a `TypeError`.

#### `Rulebook.fromText(text, registry, options)`

```ts
static fromText(text: string, registry: Registry<any>, options?: RulebookTextOptions): Rulebook;
```

The same, from text; its imports resolve from `options.baseDir`, or come as text in `options.imports` (since 0.4).
`text` that isn't a string, an option it doesn't take, a `baseDir` that isn't a string, both options at once, or an
`imports` map [`RulebookTextOptions`](#rulebooktextoptions) refuses is a `TypeError`.

#### `Rulebook.check(text, registry, options)`

```ts
static check(text: string, registry: Registry<any>, options?: RulebookTextOptions): string[];
```

Every problem `fromText` would throw for, one string each; `[]` when the text is clean. YAML that doesn't parse is one
problem (`YAML: …`). Never throws for a problem in the text; a broken registry (one without `producers` or `actions`)
still throws, and so do `text` that isn't a string and options `fromText` wouldn't take (a `TypeError`). Given a macro
file, it says so, and to use `Rulebook.checkMacros`.

#### `Rulebook.checkMacros(text, registry, options)`

```ts
static checkMacros(text: string, registry: Registry<any>, options?: RulebookTextOptions & { path?: string }): string[];
```

Since 0.3: every problem in a macro file's text, against `registry`; `[]` when it's clean. Each macro in the file is
checked as a rulebook calling it would check it, whether or not one does: its name, its params and calls, cycles, and
its body against the registry's functions, keys and shapes. A macro file has no `needs`, so the keys it knows are the
ones the registry names: `initialKeys`, any action's or producer's `writes`, and the keys of `shapes`. A key only a
rulebook's `needs` declares is reported as unknown; declare it in its producer's `writes`. A param stands for any
value, so a field read through one is checked where the macro is called. Imports resolve from `options.baseDir`, or
come from `options.imports`, relative to this file (without either, they are a problem and aren't read, and the
file's own macros are still checked), and an
imported file's macros are checked as far as this file's macros call them; check that file to check the rest. Since
0.4, `options.path` says where the file sits, relative to `baseDir` or to the imports' paths: its imports then resolve
from its own folder, and an import that leads back to it is a cycle (`imports form a cycle: a.macros.yaml ->
b.macros.yaml -> a.macros.yaml`), as `belaykit-rulebook check` reports one. Without it, text has no place, so such an
import reads the file again: its macros are reported as defined in both, and the cycle is reported from the imported
file. A `path` without `baseDir` or `imports`,
or one that isn't a file's (`.`), or one whose `imports` entry holds other text than the checked file, is a
`TypeError`. The file's own problems name the macro without a file (`macro "x": …`), and the registry's own problems
are listed too.
Given a rulebook, it says so, and to use `Rulebook.check`. It throws as `Rulebook.check` does.

#### `rulebook.sections`, `rulebook.declaredKeys`

```ts
readonly sections: Section[];
readonly declaredKeys: string[];
```

The sections as loaded, and every `needs` key across them. Both are copies: changing them doesn't change the
rulebook.

#### `rulebook.describeFunctions()`

```ts
describeFunctions(): string;
```

What this rulebook may call, as Markdown (since 0.3): [`describeFunctions(registry)`](#describefunctions) for its
registry, then the macros of the files it imports itself, by name, each with its call form, file, description and
body as written. A rulebook without imports gives exactly `describeFunctions(registry)`.

#### `rulebook.initialize(initial)`

```ts
initialize<Initial extends Record<string, unknown>>(initial: Initial): Initial & WorkingSet;
```

A copy of the agent's initial working set, with nothing added: a `needs` key is absent until its section gathers it
(it is gathered when present, and not holding `undefined`). Throws a `TypeError` naming the key when `initial` already holds a declared `needs`
key, `null` included, since it would count as gathered and its producer would never run.

#### `rulebook.provider(deps, options)`

```ts
provider(deps?: unknown, options?: { onUnclaimed?: 'next' | 'no_match' }): ChoiceProvider<WorkingSet>;
```

The choice provider, with the deps its producers and actions receive. They're fixed when you pass the provider to
`new Agent`, so every run of that agent gets the same deps. When no section offers a choice (none claims the working
set, or a gather-only section has nothing left to gather), `onUnclaimed` decides (since 0.5). With `'next'`, the
default, it returns `null`, so it composes with code providers through `chain`. With `'no_match'`, it returns an
empty set, so the run ends `no_match` with that iteration in the trace; that fits a rulebook that is the agent's only
provider or the last in a `chain`, since an empty set claims the iteration and the providers after it don't run.
Each set is named for its section (with `'no_match'`, `no section` when none claimed), and carries the section's
`why` and `detail: { whenFalse, notApplicable? }` ([`SectionDetail`](#sectiondetail)): the sections before it, those
asked and answered no in `whenFalse`, those out of scope (their `applies` false) in `notApplicable` ([Reading the
trace](../rulebooks.md#reading-the-trace)).
Throws a `TypeError` for options that aren't a plain object (a `Map` or a class instance included), an unknown option, or an `onUnclaimed` other than the two.
Each rule becomes a choice named by its `id`, carrying its `why`. A `selectFirst` rule matches on the first item, in list order, for which its `when` holds; its
action receives `selected`, and its trace entry `detail: { <name>: <index> }`. A rule whose action has a `guard` is
checked against it first: a false guard doesn't match (`detail: { guard: false }`), and the rule's `when` and
selection aren't evaluated. A section's `applies`, a `when` or a guard that evaluates to anything but a boolean (or
throws), or a `selectFirst` expression
that evaluates to anything but a list, ends the run `failed`, naming the section (and rule).

#### `rulebook.regather(workingSet, key)`

```ts
regather(workingSet: WorkingSet, key: string): void;
```

Has a `needs` key gathered again: removes it from the working set, so its section gathers it again. Called from an
action (actions are the working set's only writers). Throws a `TypeError` for a key this
rulebook doesn't declare.

#### `rulebook.runFixture(options)`

```ts
runFixture(options: {
  fixture: Fixture;
  deps?: unknown;
  finishChecker: FinishChecker<WorkingSet>;
  finalizer?: Finalizer<WorkingSet, unknown>;
  maxIterations?: number;
}): Promise<FixtureRun>;
```

Runs the rulebook on the core's `Agent`, alone (not chained with code), with producers replaced by `fixture.produce`,
the registry's real actions given `deps`, and the finalizer if given. A `needs` key the run asks for and `produce`
lacks fails the run, and is named as a mismatch. The run uses the default trace. Rejects with a `TypeError` for an
option it doesn't take, or without `fixture` or `finishChecker`.

#### `rulebook.decide(initial, options)`

```ts
decide(initial?: Record<string, unknown>, options?: { deps?: unknown; maxIterations?: number; onCopyLoss?: 'drop' | 'fail' }): Promise<Decision>;
```

The rulebook as a decision function ([Deciding with a rulebook](../rulebooks.md#deciding-with-a-rulebook)): a run on
the core's `Agent`, from `initialize(initial)`, until every key in the rulebook's `outputs` is present. Always resolves;
an output or `needs` key already present in `initial` fails the run, naming it. `deps` reach producers and actions;
`maxIterations` bounds the run (default 25). Since 0.4, `onCopyLoss` says what happens to a key that a copy of an
output or evidence value leaves out without an error: `'drop'` (the default) leaves it out, and `'fail'` fails the
decision, naming it. The trace is the default one. Rejects with a `TypeError` when the rulebook declares no
`outputs`, for an option it doesn't take, or for an option's bad value (`maxIterations: 0`, `onCopyLoss: 'strict'`).
What it resolves to, its copies, `decidedBy` and `evidence` included, is a [`Decision`](#decision).

### `RulebookTextOptions`

```ts
type RulebookTextOptions =
  | { baseDir?: string; imports?: never }                    // where the rulebook's imports resolve from
  | { baseDir?: never; imports: Record<string, string> };   // the macro files as text, by path (since 0.4)
```

How a rulebook given as text is read (since 0.3). A file's imports resolve from its own folder; text has none, so
`baseDir` stands in for it, and a relative `baseDir` is resolved from the current directory (`process.cwd()`). Or,
since 0.4, `imports` holds the macro files themselves, so nothing is read from disk (a bundle, say): each key is a
path as `imports:` writes it, relative to the text it comes with (the rulebook, or for `checkMacros` the macro file),
and a file's own imports resolve relative to that file, as on disk; `./a.macros.yaml`, `x/../a.macros.yaml` and
`a.macros.yaml/` are one file, and a path may climb above the text's folder (`../shared/a.macros.yaml`), so any
folder's layout can be given as text. An import the map doesn't hold is a load problem (`not among the given
imports`), and so is an absolute one. The two options can't be given together; `imports` must be a plain object (for
a `Map`, pass `Object.fromEntries(map)`), and a value that isn't a string, two keys naming one file, or an absolute key
or one naming a folder (`.`, `..`) is a `TypeError`. Text with `imports:` and neither option is a load problem.
In 0.3 this was an `interface`; it's a type now, so code that `extends` it uses an intersection (`&`) instead.

### `Decision`

```ts
type Decision =
  | { status: 'completed'; outputs: Record<string, unknown>; decidedBy: Record<string, DecidedBy>; evidence: Record<string, unknown>; trace: TraceEntry[] }
  | { status: 'no_match' | 'failed'; error: string; evidence: Record<string, unknown>; trace: TraceEntry[] };
```

What `decide` resolves to. Every decision has `evidence` (since 0.4): the rulebook's `evidence` keys present when the
run ended, `null` included and absent ones left out, so `{}` when it declares none or the initializer failed. Outputs
and evidence are copies of plain data, made with `structuredClone`; a value that can't be copied makes the decision
`failed`, naming where it is: a class instance anywhere inside it, built-ins such as `Error`, `URL` and `Buffer`
included (a copy would drop its class, private fields and getters), a function, a symbol, a getter that throws. An
evidence key that can't be copied is left out of `evidence`. What a copy loses without an error (a symbol key, a key
that isn't enumerable, an own key on a `Map`, `Set`, `Date`, `RegExp` or buffer, a `RegExp`'s non-zero `lastIndex`,
which a copy resets to 0) is let go, or with `onCopyLoss: 'fail'` makes the decision `failed` too. The run's own message, if it had one, comes first.
`completed`: every output is present, with its value in `outputs` and the rule that decided it in `decidedBy` (since
0.4); an output that no rule's action set (something else wrote it, such as a producer beyond the key it gathers)
makes the decision `failed` instead, naming it, and so does one present when a run ends `no_match`. `no_match`: nothing
applied (no section claimed the working set, or one claimed and no rule held); `error` names the unset outputs and the
sections as the provider asked them (those before the claiming one, false or not applicable, that one, and the rest
as not reached). `failed`:
something broke; `error` is the run's own message, then `decide`'s own problems (an output no rule decided, a value
that can't be copied), joined by `; `.

### `DecidedBy`

```ts
interface DecidedBy {
  section: string;     // the section's name
  rule: string;        // the rule's id, or <section>#<n>: its choice's name in the trace
  iteration: number;   // the iteration its action ran in
}
```

The rule that decided an output (since 0.4): the last rule whose action gave it a new value, by `Object.is`. Writing
the value the output already holds, or a change inside it, such as a push into a list it holds, isn't a new value.
Every output of a completed decision has one: a decision whose output was set some other way is `failed`.

### `Section`

```ts
interface Section {
  name: string;
  why: string | null;              // what the section asks, or null (since 0.5)
  applies: string | null;          // where it applies, checked before when, or null for everywhere (since 0.5)
  when: string;
  needs: Record<string, string>;   // needs key → producer name
  hitPolicy: 'FIRST' | 'ALL';
  rules: Rule[];
}
```

A section as loaded: what it asks, where and when it applies, what it gathers, how its rules are selected, and its
rules. Its expressions are as written: a call to a macro shows the call, not its expansion. In TypeScript, a
`Section` you build yourself (a test double, say) needs `why` and `applies` too (`null` for none).

### `SectionDetail`

```ts
interface SectionDetail {
  whenFalse: { section: string; why?: string }[];
  notApplicable?: string[];
}
```

The `detail` of every trace entry for a set the rulebook returned (since 0.5): the sections before the one that
claimed the iteration (with `onUnclaimed: 'no_match'`, and always in `decide`, every section when none claimed), in
order, in two lists. `whenFalse`: those asked and answered no, whose `when` was false (and whose `applies` held, if
they have one), each with its `why` when it has one; `[]` when none ([Reading the
trace](../rulebooks.md#reading-the-trace)). `notApplicable`: the names of those out of scope, whose `applies` was
false, present only when there is one ([A section's scope](../rulebooks.md#a-sections-scope-applies)). An iteration whose provider threw (a section's `applies` or `when` that failed or
wasn't a boolean) has no set, so its partial entry, marked `failed: true`, has no `detail`. The core types
`TraceEntry.detail` as `unknown`, since any provider may set it, so in TypeScript read a rulebook's as
`entry.detail as SectionDetail | undefined` and check it: `(entry.detail as SectionDetail | undefined)?.whenFalse`.

### `Rule`

```ts
interface Rule {
  id: string;                                                  // its own id, or `<section>#<n>`
  selectFirst: { name: string; expression: string } | null;
  when: string;
  action: string;
  params: Record<string, unknown>;                             // the rule's `then:` fields besides `action`
  why: string | null;
}
```

A rule as loaded. Each becomes a choice at run time, named by its `id`; explicit ids are unique within a section. Its
expressions are as written: a call to a macro shows the call, not its expansion.

### `WorkingSet`

```ts
type WorkingSet = Record<string, unknown>;
```

A working set as a rulebook sees it: `ws` in CEL. Every key is the agent's; a `needs` key is gathered when it is
present. (Before 0.2 the plugin kept a list, `gathered`; a rulebook that reads `ws.gathered` now fails to load, saying
to test `has(ws.<key>)`.)

## The registry

### `Registry`

```ts
interface Registry<Deps = unknown> {
  producers: Record<string, Producer<Deps>>;
  actions: Record<string, RegisteredAction<Deps>>;
  functions?: RegisteredFunction[];
  version?: string;                    // printed in the function reference's header
  initialKeys?: string[];              // ws keys the agent sets when it initializes the working set
  shapes?: Record<string, JsonSchema>; // a JSON Schema per ws key, for the field checks at load
}
```

What a rulebook may name. Each agent supplies its own, as a plain object in this shape; a key outside it is a load
problem. Function names match `^[a-z][a-zA-Z0-9_]*$`, conventionally `<prefix>_<name>`; a dotted name is refused,
and so are the name `belaykit`, a method on its type, `BelayKit`, and a method on `dyn` that would overlap a helper
(its name and arguments), which belong to (or would also apply to) BelayKit's own helpers
([Rulebooks](../rulebooks.md#belaykits-helpers)).

`shapes` describe ws keys for the loader: every field a rulebook reads is followed through them, at any depth, from
`ws.<key>`, from a `selectFirst` binding over `ws.<key>` (an item of the list) and from a CEL list macro's variable (`exists`,
`all`, `exists_one`, `map`, `filter`). A field no shape allows is a load error, and so is a string literal compared
(`==`, `!=`, `in [...]`) with a field whose shape lists its values (`enum`, `const`) but not that one. Checking stops at an object whose
`additionalProperties` isn't `false` (`unevaluatedProperties` doesn't close one for the check), at a key without a
shape, and at a non-local `$ref`; a tuple's `prefixItems` describe their own indexes. A shape must be for a key
the registry or the rulebook declares (`initialKeys`, `writes`, `needs`). Working-set values aren't validated against
shapes.

### `Producer`

```ts
interface Producer<Deps = unknown> { writes?: string[]; run(ws: WorkingSet, deps: Deps): Promise<unknown> }
```

Fills one `needs` key: returns its value. `null` is a valid answer ("looked, found nothing") and counts as gathered;
`undefined` fails the run, naming the producer and the key, since the key would read as absent. `writes` names the
keys it sets, for the loader's key check. Any other key on a producer is a load problem, for one made from a class
too: dependencies come through `deps`.

### `RegisteredAction`

```ts
interface RegisteredAction<Deps = unknown> {
  writes?: string[];
  params?: JsonSchema;   // the rule's `then:` fields besides `action`, checked at load
  templates?: string[];  // the params a rule may fill from the case
  guard?: string;        // CEL on ws that must hold for any rule to run it
  run(ws: WorkingSet, context: ActionContext<Deps>): Promise<void>;
}
```

An action a rule may name, with the keys it writes and the params it takes. A rule's params are checked against
`params` when the rulebook loads: a missing required param, a value the schema refuses or a param the schema doesn't
name is a load error naming the rule and the param. The schema is closed by default: one that doesn't set
`additionalProperties` or `unevaluatedProperties` itself is read with `unevaluatedProperties: false`, which also counts
the params `allOf`, `$ref` or `if`/`then` allow. An action without `params` takes none, so a rule that passes any is a
load error too.

`templates` names the params whose text a rule may fill from the case, with placeholders, CEL inside braces
(`"{ws.customer.name} wrote"`; [Templated params](../rulebooks.md#templated-params)). Each must be a top-level param of
`params` whose schema is a plain string: `type: "string"` with annotations only (`description`, `title`, `examples`,
`default`, `deprecated`, `readOnly`, `writeOnly`, `$comment`). Placeholders are checked at load like a rule's `when`,
and filled just before the action runs; a value that isn't a string, number or boolean fails the run. A brace in a
param the action doesn't template is a load error.

`guard` is a CEL expression on `ws` that must hold for any rule to run the action
([Guarded actions](../rulebooks.md#guarded-actions)). It's evaluated before the rule's `when` and selection, which
aren't evaluated when it's false: the rule doesn't match, with `detail: { guard: false }` in the trace. It's checked
again just before the action runs (in an `ALL` section an earlier action may have changed `ws`), and one that no
longer holds fails the run. It's checked at load like a `when`, once per action, for the actions a rulebook names; one
that throws or isn't a boolean at run time fails the run. A last `when: "true"` rule on a guarded action isn't a section's catch-all.

Any key on an action besides these five is a load problem, for one made from a class too: dependencies come through
`deps`.

### `JsonSchema`

```ts
type JsonSchema = boolean | Record<string, unknown>;
```

A JSON Schema, draft 2020-12: what zod 4's `z.toJSONSchema` writes, so an agent that already describes its data with
zod can pass that description as is. A schema without `$schema` is read as 2020-12.

### `ActionContext`

```ts
interface ActionContext<Deps = unknown> {
  params: Readonly<Record<string, unknown>>;   // the rule's `then:` fields besides `action`, templates filled; frozen
  deps: Deps;
  selected?: SelectedItem;                     // present when the rule has `selectFirst`
}
```

What a registered action receives beside the working set. `params` have passed the action's `params` schema at load;
a templated param holds the filled text, the rule's own params keep the template.

### `SelectedItem`

```ts
interface SelectedItem { name: string; item: unknown; index: number }
```

The item a `selectFirst` rule selected: its binding name, the item, and its index in the list. The index lets an
action replace the item rather than mutate it.

### `RegisteredFunction`

```ts
interface RegisteredFunction {
  signature: string;                                   // e.g. 'app_isBlank(string): bool'
  handler: (...args: any[]) => unknown;
  description?: string;                                // shown in the function reference
  params?: { name: string; description?: string }[];   // shown in the function reference
  keyArgs?: { key: number; in: number };
}
```

A pure CEL function a rulebook may call. The signature uses CEL's type names (`string`, `bool`, `int`, `uint`,
`double`, `bytes`, `dyn`, `list<T>`, `map<K, V>`); an `int` argument reaches the handler as a `BigInt`. With `keyArgs`, argument `key` names a field of argument `in`, and a
string-literal key passed with `ws` or `ws.<key>` as its container is checked at load like a field reference. Only for
global functions; a method with `keyArgs` is refused.

### `describeFunctions`

```ts
function describeFunctions(registry: Registry<any>): string;
```

What a rulebook may call, as Markdown: BelayKit's helpers (`belaykit.*`) first, then the registry's functions, each
with its signature, description and parameters, a note for `keyArgs`, and `version` in the header when set. CEL's
built-in functions are left out. Throws when a function fails to register.
`belaykit-rulebook reference`, without a file, prints it.

## Fixtures

### `Fixture`

```ts
interface Fixture {
  initial: Record<string, unknown>;          // passed to rulebook.initialize
  produce?: Record<string, unknown>;         // the value each needs key gets; producers aren't called
  expect: { status: 'completed' | 'no_match' | 'failed'; fired?: string[]; result?: unknown; error?: string };
}
```

A rulebook run written as text: where it starts, what producers return, how it should end. `fired` is compared with
every iteration's `fired`, concatenated in order; `result` with the run's result, by deep equality; `error` must be
part of a failed run's error message.

### `FixtureRun`

```ts
interface FixtureRun {
  status: 'completed' | 'no_match' | 'failed';
  result?: unknown;
  error?: string;
  trace: TraceEntry[];
  workingSet: WorkingSet | null;
  mismatches: string[];
}
```

What `rulebook.runFixture` returns. `mismatches` is empty when `fixture.expect` holds. `result` is present unless the
run failed; `error` (the message) only when it failed.

### `loadFixture`

```ts
function loadFixture(path: string): Fixture;
```

Reads a YAML fixture, resolving a relative `path` from the current directory. Throws naming the file and each problem
when it's malformed: YAML that doesn't parse, or a fixture of the wrong shape.

## Versions

### `version`

```ts
const version: string;
```

The package's version, as in its `package.json`. It names the release, not the installed files: a locally edited copy
reports the same version.

### `schemaVersions`

```ts
const schemaVersions: readonly number[];
```

The rulebook `version:` values this package reads, today `[1]`. A rulebook with any other version is a load error. A
macro file's `version:` is `1` too.

## The command

`belaykit-rulebook` (installed with the package; run it with `npx` or from a `package.json` script) runs
`Rulebook.check` on rulebooks and `Rulebook.checkMacros` on macro files (since 0.3; a file with `macros:` and no
`sections:` is a macro file), or prints `describeFunctions`:

```bash
npx belaykit-rulebook check <file>... --registry <module>#<export>   # exit 0 when every file is clean, 1 otherwise
npx belaykit-rulebook reference [<file>] --registry <module>#<export>
```

`--registry` names the module, resolved from the current directory, and the export holding the registry. Each problem
is printed prefixed by its file; a fatal error (a bad registry) is prefixed `belaykit-rulebook:`. A file's imports
resolve from its own folder, and a macro file whose imports lead back to it is a cycle. `reference` with a rulebook prints `rulebook.describeFunctions()`, its macros
included; a rulebook with problems prints them instead, and exits 1.
