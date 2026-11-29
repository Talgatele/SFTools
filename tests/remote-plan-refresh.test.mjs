import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Exercise the real canvas-update method without bootstrapping WebGL/Angular in Node.
const source = ts.createSourceFile('PlannerComponent.ts', readFileSync(new URL('../src/app/Components/Planner/PlannerComponent.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PlannerComponent');
const method = declaration.members.find(node => node.name?.getText(source) === 'refreshRemotePlan');
const compiled = ts.transpileModule(`class RemotePlanHarness { ${method.getText(source)} }`, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}}).outputText;
const Harness = new Function(`${compiled}; return RemotePlanHarness;`)();
function fixture(plan, activeId = 'active') {
 const calls = [];
 const harness = new Harness();
 Object.assign(harness, {
  planManager: {activePlanId: () => activeId, activePlan: () => plan, isReadOnlyPlan: () => false},
  history: {clear: () => calls.push('clear-history')},
  cancelCalculation: () => calls.push('cancel-calculation'),
  graphContainerRef: {nativeElement: 'canvas'},
  planSerializer: {reviveGraph: graph => ({...graph, revived: true})},
  plannerGraph: {restore: (...args) => calls.push(args), clear: () => calls.push('clear-canvas')},
 });
 return {harness, calls};
}
test('incoming active-plan changes replace the visible graph and invalidate stale calculations and undo', () => {
 const {harness, calls} = fixture({id: 'active', graph: {nodes: [{id: 'remote'}], edges: []}});
 harness.refreshRemotePlan(['active']);
 assert.deepEqual(calls, ['cancel-calculation', 'clear-history', ['canvas', {nodes: [{id: 'remote'}], edges: [], revived: true}, false]]);
 assert.equal(harness.renderedPlanId, 'active');
});
test('unrelated remote plans do not interrupt the current calculation or canvas', () => {
 const {harness, calls} = fixture({id: 'active', graph: null});
 harness.refreshRemotePlan(['another-plan']);
 assert.deepEqual(calls, []);
});
test('a remotely cleared graph or deleted active plan clears stale nodes', () => {
 for (const plan of [{id: 'active', graph: null}, null]) {
  const {harness, calls} = fixture(plan);
  harness.refreshRemotePlan(['active']);
  assert.deepEqual(calls.at(-1), ['canvas', {nodes: [], edges: []}, false]);
 }
});
