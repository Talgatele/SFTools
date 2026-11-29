import {GraphEdge} from '@src/Model/Planner/Graph/GraphEdge';
import {ItemAmount} from '@src/Model/Data/Entities/Parts/ItemAmount';
import {Formulas} from '@src/Model/Planner/Formulas';
import {MachineGroupNormalizer} from '@src/Model/Planner/MachineGroupNormalizer';
import {MachineGroup} from '@src/Model/Planner/Solver/Response/MachineGroup';
import {Node} from '@src/Model/Planner/Solver/Response/Node';
import {RecipeNode} from '@src/Model/Planner/Solver/Response/RecipeNode';

export interface OutputMachineGroup
{
	readonly groups: MachineGroup[];
	readonly amount: number;
	readonly target: Node;
	readonly inputs: ItemAmount[];
}

/** Suggest dedicated machines only where each group can run independently on one output. */
export function outputMachineGroups(
	nodes: readonly Node[],
	edges: readonly GraphEdge[],
	normalizer: MachineGroupNormalizer,
	clockFor: (node: RecipeNode) => number,
): Map<string, OutputMachineGroup[]>
{
	const nodesById = new Map(nodes.map(node => [node.id, node]));
	const outgoing = new Map<string, GraphEdge[]>();
	for (const edge of edges) {
		if (Number.isFinite(edge.amount) && edge.amount > 0 && nodesById.has(edge.targetId)) {
			const branches = outgoing.get(edge.sourceId);
			if (branches) branches.push(edge);
			else outgoing.set(edge.sourceId, [edge]);
		}
	}

	const result = new Map<string, OutputMachineGroup[]>();
	for (const node of nodes) {
		const branches = outgoing.get(node.id);
		if (!(node instanceof RecipeNode) || !branches || branches.length < 2 || node.target <= 0
			|| node.outputs.length !== 1 || !node.machine.canOverclock || node.hasCapacityShortage()
			|| node.groups.some(group => group.sloops > 0)) {
			continue;
		}
		const [output] = node.outputs;
		const allocated = branches.reduce((total, branch) => total + branch.amount, 0);
		if (output.maxAmount <= 0 || branches.some(branch => branch.itemClassName !== output.item.className)
			|| Math.abs(allocated - output.maxAmount) > Math.max(1e-6, output.maxAmount * 1e-6)) {
			continue;
		}
		const clock = normalizer.roundClock(clockFor(node));
		const outputGroups = branches.flatMap(branch => {
			const share = branch.amount / output.maxAmount;
			const target = node.target * share;
			let groups = normalizer.generateForTarget(target, clock, 0, 'underclock-last');
			// Make room for a 1% last machine by slowing just one other machine if possible.
			if (groups.some(group => group.clockSpeed > clock) || Formulas.groupCapacity(groups) - target > 1.01e-6) {
				const fullMachines = Math.floor(target * 100 / clock) - 1;
				const adjustedClock = target * 100 - fullMachines * clock - 1;
				if (fullMachines >= 0 && adjustedClock >= 1 && adjustedClock <= clock) {
					groups = [
						...(fullMachines > 0 ? [{machines: fullMachines, clockSpeed: clock, sloops: 0}] : []),
						{machines: 1, clockSpeed: normalizer.roundClock(adjustedClock), sloops: 0},
						{machines: 1, clockSpeed: 1, sloops: 0},
					];
				} else {
					groups = normalizer.generateForTarget(target, clock, 0, 'clock-equally');
				}
			}
			const machines = groups.reduce((sum, group) => sum + group.machines, 0);
			if (target < machines / 100 - 1e-9) {
				return [];
			}
			const inputs = node.inputs.map(({item, maxAmount}) => ({item, amount: maxAmount * share}));
			return [{groups, amount: branch.amount, target: nodesById.get(branch.targetId)!, inputs}];
		});
		if (outputGroups.length === branches.length) {
			result.set(node.id, outputGroups);
		}
	}
	return result;
}
