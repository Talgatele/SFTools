import '@angular/compiler';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {outputMachineGroups} from '../src/app/Model/Planner/Graph/OutputMachineGroups.ts';
import {MachineGroupNormalizer} from '../src/app/Model/Planner/MachineGroupNormalizer.ts';
import {ProductNode} from '../src/app/Model/Planner/Solver/Response/ProductNode.ts';
import {RecipeNode} from '../src/app/Model/Planner/Solver/Response/RecipeNode.ts';
import {SettingsDefaults} from '../src/app/Model/Settings/SettingsDefaults.ts';

const item = {className: 'IronIngot', name: 'Iron Ingot'};
const machine = {canOverclock: true, manufacturingSpeed: 1, sloopSlots: 2, sloopBoost: 1};
const ironOre = {className: 'IronOre', name: 'Iron Ore'};
const copperOre = {className: 'CopperOre', name: 'Copper Ore'};
const recipe = {name: 'Iron Alloy Ingot', time: 12,
	ingredients: [{item: ironOre, amount: 8}, {item: copperOre, amount: 2}], products: [{item, amount: 15}]};
const normalizer = new MachineGroupNormalizer();

function split(amounts, {sloops = 0, products = recipe.products, clock = 100} = {}) {
	const source = new RecipeNode('source', 12, [{machines: 12, clockSpeed: 100, sloops}], machine, {...recipe, products});
	const targets = amounts.map((rate, i) => new ProductNode(String(i), rate, item));
	const edges = targets.map(target => ({sourceId: source.id, targetId: target.id, itemClassName: item.className, amount: target.amount}));
	return outputMachineGroups([source, ...targets], edges, normalizer, () => clock).get(source.id);
}

test('assigns full clocks and one remainder to each Iron Alloy Ingot branch', () => {
	const groups = split([220, 200, 480]);
	const clocks = groups => groups.map(({machines, clockSpeed}) => [machines, clockSpeed]);
	assert.deepEqual(groups.map(({groups, amount, target}) => [clocks(groups), amount, target.id]), [
		[[[2, 100], [1, 93.3334]], 220, '0'],
		[[[2, 100], [1, 66.6667]], 200, '1'],
		[[[6, 100], [1, 40]], 480, '2'],
	]);
	assert.deepEqual(split([220, 200, 480], {clock: 125}).map(({groups}) => clocks(groups)), [
		[[2, 125], [1, 43.3334]], [[2, 125], [1, 16.6667]], [[5, 125], [1, 15]],
	]);
});

test('keeps exact full groups and shifts work to a remainder below the minimum clock', () => {
	const [exact, tiny] = split([150, 225.375, 524.625]);
	assert.deepEqual(exact.groups, [{machines: 2, clockSpeed: 100, sloops: 0}]);
	assert.deepEqual(tiny.groups, [
		{machines: 2, clockSpeed: 100, sloops: 0},
		{machines: 1, clockSpeed: 99.5, sloops: 0},
		{machines: 1, clockSpeed: 1, sloops: 0},
	]);
});

test('scales each ingredient to the branch output rate', () => {
	const groups = split([220, 200, 480]);
	assert.deepEqual(groups[2].inputs, [{item: ironOre, amount: 256}, {item: copperOre, amount: 64}]);
	for (const [index, expected] of [480, 120].entries()) {
		const allocated = groups.reduce((sum, branch) => sum + branch.inputs[index].amount, 0);
		assert.ok(Math.abs(allocated - expected) < 1e-9);
	}
});

test('only suggests groups for a fully routed single output with independently attainable rates', () => {
	assert.equal(split([900]), undefined);
	assert.equal(split([220, 200]), undefined);
	assert.equal(split([220, 200, 481]), undefined);
	assert.equal(split([0.5, 899.5]), undefined);
	assert.equal(split([220, 200, 480], {sloops: 1}), undefined);
	assert.equal(split([220, 200, 480], {products: [...recipe.products, {item: {className: 'Byproduct'}, amount: 1}]}), undefined);
});

test('migrates the old saved graph default while keeping current display choices', () => {
	const display = machineDisplay => SettingsDefaults.normalize({graph: {machineDisplay}}).graph.machineDisplay;
	assert.equal(display('total-and-groups'), 'output-groups');
	for (const mode of ['output-groups', 'stored-groups', 'decimal', 'percent', 'groups-only']) {
		assert.equal(display(mode), mode);
	}
});
