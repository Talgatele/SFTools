/** Three-way merging never guesses between two different edits to the same value. */
const CONFLICT = Symbol('conflict');
type JsonObject = Record<string, any>;
function object(value: any): value is JsonObject { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function equal(a: any, b: any): boolean
{
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
	if (object(a) && object(b)) {
		const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
		return [...keys].every(key => equal(a[key], b[key]));
	}
	return false;
}
function fields(base: any, local: any, remote: any, field = ''): any
{
	if (equal(local, remote) || equal(base, remote)) return local;
	if (equal(base, local)) return remote;
	// Graphs are coupled structures: never splice two independently calculated graphs.
	if (field === 'graph') return CONFLICT;
	if (!object(base) || !object(local) || !object(remote)) return CONFLICT;
	const result: JsonObject = Object.create(null);
	for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
		const value = fields(base[key], local[key], remote[key], key);
		if (value === CONFLICT) return CONFLICT;
		if (value !== undefined) result[key] = value;
	}
	return result;
}
function entities(base: JsonObject[], local: JsonObject[], remote: JsonObject[], plans: boolean): JsonObject[] | typeof CONFLICT
{
	const index = (rows: JsonObject[]): Map<string, JsonObject> => {
		if (rows.some(row => !object(row) || typeof row['id'] !== 'string') || new Set(rows.map(row => row['id'])).size !== rows.length) throw new Error('Invalid IDs');
		return new Map(rows.map(row => [row['id'], row]));
	};
	const b = index(base), l = index(local), r = index(remote);
	const result: JsonObject[] = [];
	// Keep server order, with new local rows appended; explicit order properties are merged as fields.
	for (const id of new Set([...r.keys(), ...l.keys(), ...b.keys()])) {
		const before = b.get(id), ours = l.get(id), theirs = r.get(id);
		if (plans && before && ours && theirs) {
			// Calculated graphs and their inputs form one unit. Preserve a variant rather than
			// combining one player's graph with another player's incompatible calculation settings.
			const calculation = (p: JsonObject): unknown[] => ['settings', 'requests', 'inputs', 'graph', 'metadata'].map(k => p[k]);
			const bc = calculation(before), lc = calculation(ours), rc = calculation(theirs);
			if (!equal(bc, lc) && !equal(bc, rc) && !equal(lc, rc)) return CONFLICT;
		}
		const row = fields(before, ours, theirs);
		if (row === CONFLICT) return CONFLICT;
		if (row !== undefined) result.push(row);
	}
	return result;
}
function validTree(store: JsonObject): boolean
{
	const folders = new Map<string, JsonObject>(store['folders'].map((f: JsonObject) => [f['id'], f]));
	const plans = new Map<string, JsonObject>(store['plans'].map((p: JsonObject) => [p['id'], p]));
	if ([...plans.keys()].some(id => folders.has(id))) return false;
	const acyclic = (rows: Map<string, JsonObject>, parent: string): boolean => {
		const done = new Set<string>();
		for (const id of rows.keys()) {
			const path = new Set<string>();
			let current: string | null = id;
			while (current != null && !done.has(current)) {
				if (path.has(current) || !rows.has(current)) return false;
				path.add(current);
				current = rows.get(current)![parent] ?? null;
			}
			for (const visited of path) done.add(visited);
		}
		return true;
	};
	if (!acyclic(folders, 'parentId') || !acyclic(plans, 'parentPlanId')) return false;
	for (const plan of plans.values()) {
		if (plan['folderId'] != null && !folders.has(plan['folderId'])) return false;
		if (plan['graph'] != null) {
			if (!Array.isArray(plan['graph']['nodes']) || !Array.isArray(plan['graph']['edges'])) return false;
			const nodes = new Set(plan['graph']['nodes'].map((n: JsonObject) => n['id']));
			if (nodes.size !== plan['graph']['nodes'].length) return false;
			if (plan['graph']['edges'].some((e: JsonObject) => !nodes.has(e['sourceId']) || !nodes.has(e['targetId']))) return false;
			if (plan['graph']['nodes'].some((n: JsonObject) => n['subplanId'] != null && !plans.has(n['subplanId']))) return false;
		}
	}
	return true;
}

export function mergeLibraryChanges(key: string, base: string | null, local: string | null, remote: string | null): string | null
{
	try {
		// A missing document can be a new library or a deliberate whole-document deletion.
		// Only a genuinely new library has an empty merge base.
		const empty = key === 'sftools.customVersions' ? [] : {plans: [], folders: []};
		const b = base === null ? empty : JSON.parse(base);
		if (local === null || remote === null) return null;
		const l = JSON.parse(local), r = JSON.parse(remote);
		if (key === 'sftools.customVersions') {
			if (![b, l, r].every(v => Array.isArray(v) && v.every(id => typeof id === 'string'))) return null;
			return JSON.stringify([...new Set([...r, ...l])].filter(id => b.includes(id) ? l.includes(id) && r.includes(id) : true));
		}
		if (![b, l, r].every(s => object(s) && Array.isArray(s['plans']) && Array.isArray(s['folders']))) return null;
		const plans = entities(b['plans'], l['plans'], r['plans'], true), folders = entities(b['folders'], l['folders'], r['folders'], false);
		if (plans === CONFLICT || folders === CONFLICT) return null;
		const merged = {...r, plans, folders};
		return validTree(merged) ? JSON.stringify(merged) : null;
	} catch { return null; }
}

/** Preserve only the changed local trees when the same value really was edited twice. */
export function preserveConcurrentEdits(key: string, base: string | null, local: string): string | null
{
	if (key === 'sftools.customVersions') return null;
	try {
		const b = base === null ? {plans: [], folders: []} : JSON.parse(base), l = JSON.parse(local);
		if (![b, l].every(s => object(s) && Array.isArray(s['plans']) && Array.isArray(s['folders'])) || !validTree(l)) return null;
		const before = new Map<string, JsonObject>([...b['plans'], ...b['folders']].map(row => [row['id'], row]));
		const plans = new Set<string>(), folders = new Set<string>();
		for (const plan of l['plans']) if (!equal(before.get(plan['id']), plan)) plans.add(plan['id']);
		for (const folder of l['folders']) if (!equal(before.get(folder['id']), folder)) folders.add(folder['id']);
		// Include children of edited folders and every dependency of a copied plan.
		let changed = true;
		while (changed) {
			const count = plans.size + folders.size;
			for (const folder of l['folders']) if (folders.has(folder['parentId'])) folders.add(folder['id']);
			for (const plan of l['plans']) {
				if (folders.has(plan['folderId']) || plans.has(plan['parentPlanId'])) plans.add(plan['id']);
				if (plans.has(plan['id'])) {
					if (plan['parentPlanId'] != null) plans.add(plan['parentPlanId']);
					for (const node of plan['graph']?.['nodes'] ?? []) if (node['subplanId'] != null) plans.add(node['subplanId']);
				}
			}
			changed = count !== plans.size + folders.size;
		}
		// Add containing folders afterwards, without dragging unrelated siblings into the copy.
		for (const plan of l['plans']) if (plans.has(plan['id']) && plan['folderId'] != null) folders.add(plan['folderId']);
		for (const id of [...folders]) {
			let parent = l['folders'].find((f: JsonObject) => f['id'] === id)?.['parentId'];
			while (parent != null && !folders.has(parent)) {
				folders.add(parent);
				parent = l['folders'].find((f: JsonObject) => f['id'] === parent)?.['parentId'];
			}
		}
		return JSON.stringify({plans: l['plans'].filter((p: JsonObject) => plans.has(p['id'])), folders: l['folders'].filter((f: JsonObject) => folders.has(f['id']))});
	} catch { return null; }
}
