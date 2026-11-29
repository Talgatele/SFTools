import '@angular/compiler';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AppStorage} from '../src/app/Model/Storage/AppStorage.ts';
import {SharedAppStorage, createAppStorage} from '../src/app/Model/Storage/SharedAppStorage.ts';
import {mergeLibraryImport} from '../src/app/Model/Storage/LibraryImport.ts';

const key = 'sftools.plans.game-version';
const journalKey = 'sftools.serverLibrary.journal';
const plan = (id, name = id, extras = {}) => ({id, name, folderId: null, parentPlanId: null, graph: null, ...extras});
const store = (plans = [], folders = []) => JSON.stringify({plans, folders});
class MemoryStorage extends AppStorage {
	constructor(entries = {}) { super(); this.values = new Map(Object.entries(entries)); }
	getItem(key) { return this.values.get(key) ?? null; }
	setItem(key, value) { this.values.set(key, value); }
	removeItem(key) { this.values.delete(key); }
	keys(prefix) { return [...this.values.keys()].filter(key => key.startsWith(prefix)); }
}
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
function serverFixture(t, entries = {}) {
	const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
	const disposables = [];
	const target = new EventTarget();
	let reloads = 0;
	globalThis.window = Object.assign(target, {location: {hostname: 'satisfactory.bitstacker.dev', reload() { reloads++; }}});
	const server = {entries: structuredClone(entries), instance: 'server-1', writes: [], offline: false, unauthorized: false, beforePut: null};
	globalThis.fetch = async (url, options = {}) => {
		if (server.offline) throw new TypeError('Network unavailable');
		const action = new URL(url, 'https://satisfactory.bitstacker.dev').searchParams.get('action');
		if (action === 'session') return json({authenticated: true, csrf: 'test-csrf'});
		if (server.unauthorized) return json({error: 'Sign in again'}, 401);
		if (options.method === 'PUT') {
			const body = JSON.parse(options.body);
			server.writes.push(body);
			if (server.beforePut) await server.beforePut(body);
			const existing = server.entries[body.key];
			if (body.revision !== (existing?.revision ?? 0)) return json({error: 'Another device changed these plans'}, 409);
			server.entries[body.key] = {value: body.value, revision: body.revision + 1};
			return json({revision: body.revision + 1});
		}
		if (action === 'revisions') return json({instance: server.instance, entries: Object.fromEntries(Object.entries(server.entries).map(([key, entry]) => [key, entry.revision]))});
		return json({instance: server.instance, entries: server.entries});
	};
	t.after(() => { for (const storage of disposables) storage.dispose(); globalThis.fetch = originalFetch; globalThis.window = originalWindow; });
	server.track = storage => disposables.push(storage);
	server.storage = async (browser = new MemoryStorage()) => {
		const storage = new SharedAppStorage({authenticated: true, csrf: 'test-csrf'}, browser);
		server.track(storage);
		await storage.initialize();
		return storage;
	};
	server.reloads = () => reloads;
	return server;
}

test('a plan saved on one device is available to a separate fresh device', async t => {
	const server = serverFixture(t);
	const desktop = await server.storage();
	desktop.setItem(key, store([plan('iron', 'Iron factory')]));
	await desktop.flush();
	assert.equal(desktop.state(), 'saved');
	const phone = await server.storage();
	assert.equal(JSON.parse(phone.getItem(key)).plans[0].name, 'Iron factory');
});

test('first sign-in imports browser plans without replacing server plans, and only imports once', async t => {
	const server = serverFixture(t, {[key]: {value: store([plan('server')]), revision: 1}});
	const browser = new MemoryStorage({[key]: store([plan('local')]), 'sftools.settings': '{"theme":"dark"}'});
	const first = await server.storage(browser);
	assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(plan => plan.id), ['server', 'local']);
	assert.equal(browser.getItem('sftools.settings'), '{"theme":"dark"}');
	assert.equal(browser.getItem(key), null, 'accepted legacy copies no longer consume browser quota');
	first.dispose();
	await server.storage(browser);
	assert.equal(server.writes.length, 1);
});

test('conflicting imported trees get fresh IDs and keep folder, subplan and graph relationships', () => {
	const local = store([
		plan('root', 'Local', {folderId: 'folder', graph: {nodes: [{id: 'node', type: 'subplan', subplanId: 'child'}], edges: []}}),
		plan('child', 'Child', {parentPlanId: 'root'}),
	], [{id: 'folder', name: 'Folder', parentId: null}]);
	const merged = JSON.parse(mergeLibraryImport(key, local, store([plan('root', 'Server')])));
	assert.equal(merged.plans.find(plan => plan.id === 'root').name, 'Server');
	const root = merged.plans.find(plan => plan.name === 'Local');
	const child = merged.plans.find(plan => plan.name === 'Child');
	const folder = merged.folders.find(folder => folder.name === 'Folder');
	assert.notEqual(root.id, 'root');
	assert.equal(child.parentPlanId, root.id);
	assert.equal(root.folderId, folder.id);
	assert.equal(root.graph.nodes[0].subplanId, child.id);
	assert.equal(merged.folders.find(entry => entry.id === folder.parentId).name, 'Imported browser plans');
});

test('legacy browser stores without folders normalize before upload, and custom versions merge', () => {
	assert.deepEqual(JSON.parse(mergeLibraryImport(key, JSON.stringify({plans: [plan('legacy')]}), null)).folders, []);
	assert.deepEqual(JSON.parse(mergeLibraryImport('sftools.customVersions', '["local","same"]', '["server","same"]')), ['server', 'same', 'local']);
	assert.throws(() => mergeLibraryImport(key, 'null', null), /invalid/);
});

test('rapid edits while a save is in flight are serialized using the acknowledged revision', async t => {
	const server = serverFixture(t);
	const storage = await server.storage();
	let release;
	server.beforePut = () => new Promise(resolve => { release = resolve; server.beforePut = null; });
	storage.setItem(key, store([plan('p', 'First')]));
	const saving = storage.flush();
	storage.setItem(key, store([plan('p', 'Second')]));
	release();
	await saving;
	assert.deepEqual(server.writes.map(write => write.revision), [0, 1]);
	assert.equal(JSON.parse(server.entries[key].value).plans[0].name, 'Second');
});

test('offline edits survive closing the page and save when that browser reconnects', async t => {
	const server = serverFixture(t);
	const browser = new MemoryStorage();
	const first = await server.storage(browser);
	server.offline = true;
	first.setItem(key, store([plan('offline')]));
	await first.flush();
	assert.equal(first.state(), 'offline');
	assert.equal(JSON.parse(browser.getItem(journalKey)).dirty[key], first.getItem(key));
	first.dispose();
	server.offline = false;
	const recovered = await server.storage(browser);
	assert.equal(recovered.state(), 'saved');
	assert.equal(JSON.parse(server.entries[key].value).plans[0].id, 'offline');
});

test('same-value conflicts automatically preserve both versions without reloading', async t => {
	const server = serverFixture(t, {[key]: {value: store([plan('same', 'Original')]), revision: 1}});
	const desktop = await server.storage();
	const phone = await server.storage();
	desktop.setItem(key, store([plan('same', 'Desktop edit')]));
	await desktop.flush();
	phone.setItem(key, store([plan('same', 'Phone edit')]));
	await phone.flush();
	assert.equal(phone.state(), 'saved');
	assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(plan => plan.name), ['Desktop edit', 'Phone edit']);
	assert.ok(phone.recoveryNotice());
	assert.equal(JSON.parse(server.entries[key].value).plans[0].id, 'same');
	assert.equal(server.reloads(), 0);
});

test('a reopened browser keeps its unsaved draft in conflict if another device saved meanwhile', async t => {
	const server = serverFixture(t, {[key]: {value: store([plan('p', 'Server')]), revision: 2}});
	const draft = store([plan('p', 'Unsaved')]);
	const browser = new MemoryStorage({[journalKey]: JSON.stringify({instance: 'server-1', dirty: {[key]: draft}, revisions: {[key]: 1}})});
	const storage = await server.storage(browser);
	assert.equal(storage.state(), 'conflict');
	assert.equal(storage.getItem(key), draft);
	assert.equal(server.writes.length, 0);
	storage.dispose();
	const again = await server.storage(browser);
	assert.equal(again.state(), 'conflict', 'reopening a conflict again must never turn it into an authorized overwrite');
	assert.equal(server.writes.length, 0);
});

test('a lost save acknowledgement is recovered when the server already has the exact draft', async t => {
	const saved = store([plan('p', 'Already committed')]);
	const server = serverFixture(t, {[key]: {value: saved, revision: 2}});
	const browser = new MemoryStorage({[journalKey]: JSON.stringify({instance: 'server-1', dirty: {[key]: saved}, revisions: {[key]: 1}})});
	const storage = await server.storage(browser);
	assert.equal(storage.state(), 'saved');
	assert.equal(server.writes.length, 0);
});

test('clean stale browser caches never resurrect plans deleted on the server', async t => {
	const server = serverFixture(t, {[key]: {value: null, revision: 3}});
	const browser = new MemoryStorage({[key]: store([plan('deleted')]), [journalKey]: JSON.stringify({instance: 'server-1', dirty: {}, revisions: {[key]: 2}})});
	const storage = await server.storage(browser);
	assert.equal(storage.getItem(key), null);
	assert.equal(server.writes.length, 0);
});

test('unsaved drafts are recovered if the server data volume was replaced', async t => {
	const server = serverFixture(t);
	const draft = store([plan('recovery')]);
	const browser = new MemoryStorage({[journalKey]: JSON.stringify({instance: 'previous-server', dirty: {[key]: draft}, revisions: {[key]: 12}})});
	const storage = await server.storage(browser);
	assert.equal(storage.state(), 'saved');
	assert.equal(JSON.parse(server.entries[key].value).plans[0].id, 'recovery');
});

test('failed initial loads never replace browser plans with an empty server library', async t => {
	const server = serverFixture(t);
	const old = store([plan('safe')]);
	const browser = new MemoryStorage({[key]: old});
	server.offline = true;
	const storage = new SharedAppStorage({authenticated: true, csrf: 'test-csrf'}, browser);
	server.track(storage);
	await assert.rejects(storage.initialize(), /Network unavailable/);
	assert.equal(browser.getItem(key), old);
	assert.equal(browser.getItem(journalKey), null);
});

test('browser quota exhaustion does not stop online server saves', async t => {
	const server = serverFixture(t);
	const browser = new MemoryStorage();
	browser.setItem = () => { throw new Error('QuotaExceededError'); };
	const storage = await server.storage(browser);
	storage.setItem(key, store([plan('large')]));
	await storage.flush();
	assert.equal(storage.state(), 'saved');
	assert.equal(storage.browserBackupAvailable(), false);
	assert.equal(JSON.parse(server.entries[key].value).plans[0].id, 'large');
});

test('expired sessions keep unsaved edits instead of silently switching to browser-only mode', async t => {
	const server = serverFixture(t);
	const storage = await server.storage();
	server.unauthorized = true;
	storage.setItem(key, store([plan('pending')]));
	await storage.flush();
	assert.equal(storage.state(), 'signed-out');
	assert.equal(JSON.parse(storage.getItem(key)).plans[0].id, 'pending');
});

test('production bootstrap refuses an unavailable private library instead of silently using local storage', async t => {
	const server = serverFixture(t);
	server.offline = true;
	await assert.rejects(createAppStorage(), /Network unavailable/);
});

test('background synchronization updates a second device without a reload', async t => {
 const server = serverFixture(t);
 const first = await server.storage();
 const second = await server.storage();
 const changed = [];
 second.changes.subscribe(keys => changed.push(...keys));
 first.setItem(key, store([plan('shared', 'New factory')]));
 await first.flush();
 await second.checkForUpdates();
 assert.equal(second.getItem(key), first.getItem(key));
 assert.deepEqual(changed, [key]);
 assert.equal(server.reloads(), 0);
 second.setItem(key, store([plan('shared', 'Second edit')]));
 await second.flush();
 assert.equal(second.state(), 'saved');
});

test('background synchronization never replaces unsaved local work', async t => {
 const server = serverFixture(t);
 const first = await server.storage();
 const second = await server.storage();
 first.setItem(key, store([plan('remote')]));
 await first.flush();
 second.setItem(key, store([plan('draft')]));
 await second.checkForUpdates();
 assert.equal(JSON.parse(second.getItem(key)).plans[0].id, 'draft');
 await second.flush();
 assert.equal(second.state(), 'saved');
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => p.id), ['remote', 'draft']);
});

test('independent plan edits from stale devices merge without losing either edit', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a'), plan('b')]), revision: 1}});
 const first = await server.storage();
 const second = await server.storage();
 first.setItem(key, store([plan('a', 'First edit'), plan('b')]));
 await first.flush();
 second.setItem(key, store([plan('a'), plan('b', 'Second edit')]));
 await second.flush();
 assert.equal(second.state(), 'saved');
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => p.name), ['First edit', 'Second edit']);
});

test('a delayed background response cannot replace an edit saved while it was loading', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const storage = await server.storage();
 const fetchNow = globalThis.fetch;
 let release;
 globalThis.fetch = async (url, options = {}) => {
  const response = await fetchNow(url, options);
  if (!options.method && String(url).includes('action=data')) await new Promise(resolve => { release = resolve; });
  return response;
 };
 const checking = storage.checkForUpdates();
 while (!release) await new Promise(resolve => setImmediate(resolve));
 storage.setItem(key, store([plan('a', 'Saved during sync')]));
 await storage.flush();
 release();
 await checking;
 assert.equal(JSON.parse(storage.getItem(key)).plans[0].name, 'Saved during sync');
});

test('folder preferences survive refresh and remain separate on different browsers', async () => {
 const {CollapsedSectionsService} = await import('../src/app/Components/Common/CollapsedSectionsService.ts');
 const browser = new MemoryStorage();
 const first = new CollapsedSectionsService(browser);
 first.set('plans:folder-1', false);
 const reopened = new CollapsedSectionsService(browser);
 assert.equal(reopened.isOpen('plans:folder-1', true), false);
 assert.equal(new CollapsedSectionsService(new MemoryStorage()).isOpen('plans:folder-1', true), true);
});

test('different graph edits, additions and folder moves merge without recovery copies', async t => {
 const folder = (id, parentId = null) => ({id, name: id, parentId});
 const graph = id => ({nodes: [{id, type: 'test'}], edges: []});
 const initial = store([plan('a'), plan('b')], [folder('one'), folder('two')]);
 const server = serverFixture(t, {[key]: {value: initial, revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store([plan('a', 'a', {graph: graph('a-node')}), plan('b'), plan('new-first')], [folder('one'), folder('two')]));
 second.setItem(key, store([plan('a'), plan('b', 'b', {graph: graph('b-node'), folderId: 'one'}), plan('new-second')], [folder('one', 'two'), folder('two')]));
 await first.flush();
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 assert.deepEqual(saved.plans.map(p => p.id).sort(), ['a', 'b', 'new-first', 'new-second']);
 assert.equal(saved.plans.find(p => p.id === 'a').graph.nodes[0].id, 'a-node');
 assert.equal(saved.plans.find(p => p.id === 'b').graph.nodes[0].id, 'b-node');
 assert.equal(saved.folders.find(f => f.id === 'one').parentId, 'two');
 assert.equal(second.recoveryNotice(), '');
 assert.equal(second.state(), 'saved');
});

test('a rename and a graph edit to the same plan combine without a copy', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store([plan('a', 'New name')]));
 second.setItem(key, store([plan('a', 'a', {graph: {nodes: [{id: 'node'}], edges: []}})]));
 await first.flush();
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 assert.equal(saved.plans.length, 1);
 assert.equal(saved.plans[0].name, 'New name');
 assert.equal(saved.plans[0].graph.nodes[0].id, 'node');
 assert.equal(second.recoveryNotice(), '');
});

test('deleting an unchanged plan while the other player edits another plan does not resurrect it', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a'), plan('b')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store([plan('a'), plan('b', 'Edited')]));
 second.setItem(key, store([plan('b')]));
 await first.flush();
 await second.flush();
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => [p.id, p.name]), [['b', 'Edited']]);
 assert.equal(second.recoveryNotice(), '');
});

test('a concurrent deletion never discards a newer edited plan', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store([plan('a', 'Important work')]));
 second.setItem(key, store());
 await first.flush();
 await second.flush();
 assert.equal(JSON.parse(server.entries[key].value).plans[0].name, 'Important work');
 assert.equal(second.state(), 'saved');
 assert.match(second.recoveryNotice(), /deletion/);
});

test('automatic copies include subplans and remap graph links but exclude unrelated plans', async t => {
 const graph = {nodes: [{id: 'node', type: 'subplan', subplanId: 'child'}], edges: []};
 const base = [plan('root', 'Original', {graph}), plan('child', 'Child', {parentPlanId: 'root'}), plan('unrelated')];
 const server = serverFixture(t, {[key]: {value: store(base), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store(base.map(p => p.id === 'root' ? {...p, name: 'Remote'} : p)));
 second.setItem(key, store(base.map(p => p.id === 'root' ? {...p, name: 'Local'} : p)));
 await first.flush();
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 const copy = saved.plans.find(p => p.name === 'Local');
 const child = saved.plans.find(p => p.parentPlanId === copy.id);
 assert.equal(saved.plans.length, 5);
 assert.equal(saved.plans.filter(p => p.name === 'unrelated').length, 1);
 assert.equal(copy.graph.nodes[0].subplanId, child.id);
 assert.equal(saved.folders.find(f => f.id === copy.folderId).name, 'Concurrent edits (saved automatically)');
 assert.equal(second.state(), 'saved');
});

test('offline drafts retain their merge baseline across refresh and rejoin automatically', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a'), plan('b')]), revision: 1}});
 const browser = new MemoryStorage();
 const first = await server.storage(), second = await server.storage(browser);
 server.offline = true;
 second.setItem(key, store([plan('a'), plan('b', 'Offline work')]));
 await second.flush();
 second.dispose();
 server.offline = false;
 first.setItem(key, store([plan('a', 'Online work'), plan('b')]));
 await first.flush();
 const reopened = await server.storage(browser);
 assert.equal(reopened.state(), 'saved');
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => p.name), ['Online work', 'Offline work']);
 assert.equal(reopened.recoveryNotice(), '');
});

test('overlapping offline edits automatically preserve a copy after refreshing', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const browser = new MemoryStorage();
 const first = await server.storage(), second = await server.storage(browser);
 server.offline = true;
 second.setItem(key, store([plan('a', 'Offline work')]));
 await second.flush();
 second.dispose();
 server.offline = false;
 first.setItem(key, store([plan('a', 'Online work')]));
 await first.flush();
 const reopened = await server.storage(browser);
 assert.equal(reopened.state(), 'saved');
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => p.name), ['Online work', 'Offline work']);
 assert.ok(reopened.recoveryNotice());
 assert.equal(server.reloads(), 0);
});

test('an acknowledgement lost before a newer local edit does not produce a false conflict copy', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const storage = await server.storage();
 const originalFetch = globalThis.fetch;
 let loseAcknowledgement = true;
 globalThis.fetch = async (url, options = {}) => {
  const response = await originalFetch(url, options);
  if (options.method === 'PUT' && loseAcknowledgement && response.ok) {
   loseAcknowledgement = false;
   storage.setItem(key, store([plan('a', 'Newer edit')]));
   throw new TypeError('Acknowledgement lost');
  }
  return response;
 };
 storage.setItem(key, store([plan('a', 'First edit')]));
 await storage.flush();
 assert.equal(storage.state(), 'offline');
 await storage.flush();
 assert.equal(storage.state(), 'saved');
 assert.deepEqual(JSON.parse(server.entries[key].value).plans.map(p => p.name), ['Newer edit']);
 assert.equal(storage.recoveryNotice(), '');
});

test('polling is scheduled every ten seconds', async t => {
 const server = serverFixture(t);
 const originalInterval = globalThis.setInterval;
 const periods = [];
 globalThis.setInterval = (callback, period, ...args) => { periods.push(period); return originalInterval(callback, period, ...args); };
 t.after(() => { globalThis.setInterval = originalInterval; });
 await server.storage();
 assert.deepEqual(periods, [10000]);
});

test('three-way merging rejects folder cycles and graph/input combinations', async () => {
 const {mergeLibraryChanges} = await import('../src/app/Model/Storage/LibraryMerge.ts');
 const folders = [{id: 'a', parentId: null}, {id: 'b', parentId: null}];
 assert.equal(mergeLibraryChanges(key, store([], folders), store([], [{...folders[0], parentId: 'b'}, folders[1]]), store([], [folders[0], {...folders[1], parentId: 'a'}])), null);
 const base = plan('a', 'a', {settings: {rate: 1}, graph: {nodes: [], edges: []}});
 const local = {...base, settings: {rate: 2}};
 const remote = {...base, graph: {nodes: [{id: 'new'}], edges: []}};
 assert.equal(mergeLibraryChanges(key, store([base]), store([local]), store([remote])), null);
});

test('a remote deletion keeps edited local work in a new tree without resurrecting the deleted ID', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store());
 second.setItem(key, store([plan('a', 'Local work')]));
 await first.flush();
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 assert.equal(saved.plans.length, 1);
 assert.notEqual(saved.plans[0].id, 'a');
 assert.equal(saved.plans[0].name, 'Local work');
 assert.equal(saved.folders.find(f => f.id === saved.plans[0].folderId).name, 'Concurrent edits (saved automatically)');
 assert.equal(second.state(), 'saved');
});

test('automatic recovery survives another device saving again during reconciliation', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(key, store([plan('a', 'Remote 1')]));
 second.setItem(key, store([plan('a', 'Local work')]));
 await first.flush();
 const originalFetch = globalThis.fetch;
 let race = true;
 globalThis.fetch = async (url, options = {}) => {
  if (options.method === 'PUT' && JSON.parse(options.body).revision === 2 && race) {
   race = false;
   server.entries[key] = {value: store([plan('a', 'Remote 2')]), revision: 3};
  }
  return originalFetch(url, options);
 };
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 assert.deepEqual(saved.plans.map(p => p.name), ['Remote 2', 'Local work']);
 assert.equal(saved.folders.length, 1);
 assert.equal(second.state(), 'saved');
});

test('simultaneous custom-version additions merge and notify the other browser', async t => {
 const versionKey = 'sftools.customVersions';
 const server = serverFixture(t, {[versionKey]: {value: '["base"]', revision: 1}});
 const first = await server.storage(), second = await server.storage();
 first.setItem(versionKey, '["base","first"]');
 second.setItem(versionKey, '["base","second"]');
 await first.flush();
 await second.flush();
 assert.deepEqual(JSON.parse(server.entries[versionKey].value), ['base', 'first', 'second']);
 await first.checkForUpdates();
 assert.equal(first.getItem(versionKey), second.getItem(versionKey));
 assert.equal(second.recoveryNotice(), '');
});

test('incoming snapshots wait until a local graph gesture has finished its debounce', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 let now = 100000;
 t.mock.method(Date, 'now', () => now);
 first.setItem(key, store([plan('a', 'Remote edit')]));
 await first.flush();
 second.deferRemoteUpdates();
 await second.checkForUpdates();
 assert.equal(JSON.parse(second.getItem(key)).plans[0].name, 'a');
 now += 1001;
 await second.checkForUpdates();
 assert.equal(JSON.parse(second.getItem(key)).plans[0].name, 'Remote edit');
});

test('reconciliation waits for gesture edits that have not reached the save queue yet', async t => {
 const server = serverFixture(t, {[key]: {value: store([plan('a'), plan('b')]), revision: 1}});
 const first = await server.storage(), second = await server.storage();
 let now = 100000;
 t.mock.method(Date, 'now', () => now);
 first.setItem(key, store([plan('a', 'Remote edit'), plan('b')]));
 await first.flush();
 second.setItem(key, store([plan('a'), plan('b', 'Local edit')]));
 second.deferRemoteUpdates();
 await second.flush();
 assert.equal(second.state(), 'saving');
 // The existing gesture debounce now queues the newest graph.
 second.setItem(key, store([plan('a'), plan('b', 'Local edit', {graph: {nodes: [{id: 'dragged', x: 10}], edges: []}})]));
 now += 1001;
 await second.flush();
 const saved = JSON.parse(server.entries[key].value);
 assert.equal(saved.plans.find(p => p.id === 'a').name, 'Remote edit');
 assert.equal(saved.plans.find(p => p.id === 'b').graph.nodes[0].x, 10);
 assert.equal(second.recoveryNotice(), '');
});
