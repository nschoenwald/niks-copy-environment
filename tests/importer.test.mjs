import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createWorld } from './foundry-mock.mjs';
import DataHelper from '../scripts/data-helper.js';
import { isSensitive } from '../scripts/sensitive.js';
import Importer, { ImportError, LOCK } from '../scripts/importer.js';

let world;
beforeEach(() => { world = createWorld(); });

const file = (settings, extra = {}) => ({ version: 3, settings, players: [], ...extra });
const setting = (key, value, scope) => ({ key, scope, value: JSON.stringify(value) });
const findRow = (analysis, key) => analysis.groups.flatMap((g) => g.settings).find((s) => s.key === key);
const defaultKeys = (analysis) => new Set(analysis.groups.flatMap((g) => g.settings).filter((s) => s.isSelected).map((s) => s.key));
const allPlayerChanges = (analysis) => new Set(analysis.players.flatMap((p) => p.differences.map((d) => d.id)));

test('settings of inactive modules are stored by the scope from the file', async () => {
  world.addModule('dice', false);
  const analysis = Importer.analyze(file([
    setting('dice.volume', 0.5, 'client'), setting('dice.skin', 'red', 'user'), setting('dice.rule', true, 'world'),
  ]));
  await Importer.execute(Importer.buildPlan(analysis, { keys: defaultKeys(analysis) }));
  assert.equal(world.local.get('dice.volume'), '0.5');
  assert.deepEqual(world.requests, [{ type: 'Setting', action: 'create', operation: { data: [
    { key: 'dice.skin', value: '"red"', user: world.self.id },
    { key: 'dice.rule', value: 'true', user: null },
  ] } }]);
});

test('a registered scope wins over the scope in the file', () => {
  world.register('dice.volume', { scope: 'client' });
  assert.equal(findRow(Importer.analyze(file([setting('dice.volume', 1, 'world')])), 'dice.volume').scope, 'client');
});

test('older files: unknown scopes are not ticked, known ones are', () => {
  world.addModule('dice', false);
  world.addDoc('dice.rule', false);
  const analysis = Importer.analyze({ version: 2, settings: [
    { key: 'dice.volume', value: '0.5' }, { key: 'dice.rule', value: 'true' },
  ] });
  assert.deepEqual([findRow(analysis, 'dice.volume').scope, findRow(analysis, 'dice.volume').isSelected], [null, false]);
  assert.deepEqual([findRow(analysis, 'dice.rule').scope, findRow(analysis, 'dice.rule').isSelected], ['world', true]);
});

test('unchanged settings are not remembered as unticked', async () => {
  world.addModule('dice');
  world.register('dice.volume', { scope: 'client', default: 0.5 });
  world.register('dice.skin', { scope: 'client', default: 'red' });
  const first = Importer.analyze(file([setting('dice.volume', 0.5, 'client'), setting('dice.skin', 'blue', 'client')]));
  assert.equal(findRow(first, 'dice.volume').isDisabled, true);
  await Importer.rememberChoices(first, new Set());

  const second = Importer.analyze(file([setting('dice.volume', 0.9, 'client'), setting('dice.skin', 'blue', 'client')]));
  assert.equal(findRow(second, 'dice.volume').isSelected, true);
  assert.equal(findRow(second, 'dice.skin').isSelected, false, 'an actual choice is remembered');

  await Importer.rememberChoices(second, new Set(['dice.volume', 'dice.skin']));
  assert.deepEqual(JSON.parse(world.local.get('niks-copy-environment.import-choices')), {});
});

test('your own role is locked, other roles are not ticked by default', () => {
  world.addUser({ name: 'Anna', role: 1 });
  const analysis = Importer.analyze(file([], { players: [
    { name: 'Me', core: { role: 1 } },
    { name: 'Anna', core: { role: 2, color: '#ff0000' } },
  ] }));
  const [me, anna] = analysis.players;
  assert.equal(me.differences[0].lock, LOCK.OWN_ROLE);
  assert.deepEqual(anna.differences.map((d) => [d.field, d.isSelected]), [['color', true], ['role', false]]);

  const plan = Importer.buildPlan(analysis, { keys: new Set(), playerChanges: allPlayerChanges(analysis) });
  assert.deepEqual(plan.players, [{ id: 'user-Anna', name: 'Anna', changes: { color: '#ff0000', role: 2 } }]);
});

test('invalid player values are locked instead of failing the import', () => {
  world.addUser({ name: 'Anna', isValid: false });
  const analysis = Importer.analyze(file([], { players: [{ name: 'Anna', core: { avatar: 'x.exe' } }] }));
  assert.equal(analysis.players[0].differences[0].lock, LOCK.INVALID);
});

test('entries without permission are locked', () => {
  world = createWorld({ role: 1 });
  world.addUser({ name: 'Anna' });
  const analysis = Importer.analyze(file(
    [setting('core.rule', 1, 'world'), setting('core.volume', 1, 'client')],
    { players: [{ name: 'Anna', core: { color: '#ff0000' } }, { name: 'Me', core: { color: '#ff0000' } }] },
  ));
  assert.equal(findRow(analysis, 'core.rule').lock, LOCK.PERMISSION);
  assert.equal(findRow(analysis, 'core.volume').isSelected, true);
  assert.deepEqual(analysis.players.map((p) => p.differences[0].lock), [LOCK.PERMISSION, null]);

  world = createWorld({ role: 3 });
  const assistant = Importer.analyze(file([setting('core.permissions', {}, 'world'), setting('core.rule', 1, 'world')]));
  assert.deepEqual(assistant.groups[0].settings.map((s) => s.lock), [LOCK.PERMISSION, null]);
});

test('a rejected import writes nothing, not even browser settings', async () => {
  world = createWorld({ dispatch: (requests) => ({ results: requests.map((r, i) => ({
    ...r, operation: { dryRun: true }, ...(i ? {} : { error: { message: 'denied' } }),
  })) }) });
  world.addModule('dice', false);
  const analysis = Importer.analyze(file([setting('dice.rule', 1, 'world'), setting('dice.volume', 1, 'client')]));
  const plan = Importer.buildPlan(analysis, { keys: defaultKeys(analysis) });
  await assert.rejects(Importer.execute(plan), (e) => e instanceof ImportError && e.message.includes('rejectedError'));
  assert.equal(world.local.has('dice.volume'), false);
});

test('files that contain nothing to import are refused', () => {
  for (const raw of [null, 5, [], {}, { hello: 1 }, { core: {}, system: {}, modules: [] }, { settings: [{ key: 'x', value: '1' }] }]) {
    assert.throws(() => Importer.parseFile(raw), ImportError);
  }
  assert.throws(() => Importer.parseFile({ version: 4, settings: [setting('a.b', 1)] }), /newerFileError/);
});

test('files of Forien\'s Copy Environment still work', () => {
  const parsed = Importer.parseFile([
    { key: 'core.a', value: '{"x":1}' },
    { name: 'Anna', core: {}, flags: {} },
    { type: '_supportingDataType', value: { compendiumFolders: [{ _id: 'f' }] } },
  ]);
  assert.deepEqual(parsed.settings, [{ key: 'core.a', scope: null, value: '{"x":1}' }]);
  assert.equal(parsed.players.length, 1);
  assert.equal(parsed.compendiumFolders.length, 1);
});

test('stored text that looks like a number survives export and import', () => {
  world.addDoc('gone.text', '123');
  world.addDoc('gone.object', { a: 1 });
  const payload = DataHelper.buildExportPayload({ selectedKeys: new Set(['gone.text', 'gone.object']) });
  assert.deepEqual(payload.settings, [setting('gone.text', '123', 'world'), setting('gone.object', { a: 1 }, 'world')]);
  assert.equal(findRow(Importer.analyze(payload), 'gone.text').isChanged, false);
});

test('a module list that only differs in disabled modules is unchanged', () => {
  world.register('core.moduleConfiguration', { scope: 'world', default: { a: true, b: false } });
  const isChanged = (value) => findRow(
    Importer.analyze(file([setting('core.moduleConfiguration', value, 'world')])), 'core.moduleConfiguration').isChanged;
  assert.equal(isChanged({ a: true, c: false }), false);
  assert.equal(isChanged({ a: true, b: true }), true);
});

test('compendium folders are created once, with parents, and existing assignments stay', () => {
  world.addFolder({ _id: 'here' });
  world.register('core.compendiumConfiguration', { scope: 'world', default: { 'x.kept': { folder: 'here' } } });
  const compendiumFolders = [
    { _id: 'child', folder: 'parent' }, { _id: 'parent', folder: 'lost' },
    { _id: 'loopA', folder: 'loopB' }, { _id: 'loopB', folder: 'loopA' },
  ];
  const { value, folders } = Importer.remapCompendiumConfiguration(JSON.stringify({
    'x.kept': { folder: 'parent' }, 'x.one': { folder: 'child' }, 'x.two': { folder: 'child' },
    'x.lost': { folder: 'nowhere' }, 'x.loop': { folder: 'loopA' }, 'x.none': { locked: true },
  }), { compendiumFolders, worldId: 'other' });
  assert.deepEqual(JSON.parse(value), {
    'x.kept': { folder: 'here' }, 'x.one': { folder: 'child' }, 'x.two': { folder: 'child' },
    'x.lost': { folder: null }, 'x.loop': { folder: 'loopA' }, 'x.none': { locked: true },
  });
  assert.deepEqual(folders, [
    { _id: 'parent', folder: null }, { _id: 'child', folder: 'parent' },
    { _id: 'loopB', folder: null }, { _id: 'loopA', folder: 'loopB' },
  ]);
});

test('a backup contains the old values and is ticked completely when imported', async () => {
  world.addModule('dice');
  world.register('dice.rule', { scope: 'world', default: 'old' });
  world.register('core.time', { scope: 'world', default: 100 });
  world.addUser({ name: 'Anna', role: 1, flags: { dice: { a: 1 } } });
  const analysis = Importer.analyze(file(
    [setting('dice.rule', 'new', 'world'), setting('core.time', 5, 'world'), setting('gone.x', 1, 'world')],
    { players: [{ name: 'Anna', core: { role: 2 }, flags: { dice: { a: 2 } } }] },
  ));
  const plan = Importer.buildPlan(analysis, {
    keys: new Set(['dice.rule', 'core.time', 'gone.x']), playerChanges: allPlayerChanges(analysis),
  });
  assert.equal(plan.missingCount, 1);
  const backup = JSON.parse(JSON.stringify(Importer.buildBackup(plan)));
  assert.equal(backup.purpose, 'backup');
  assert.deepEqual(backup.settings.map((s) => [s.key, s.value]).sort(), [['core.time', '100'], ['dice.rule', '"old"']]);
  assert.deepEqual(backup.players, [{ id: 'user-Anna', name: 'Anna', core: { role: 1 }, flags: { dice: { a: 1 } } }]);

  world.addDoc('dice.rule', 'new');
  world.addDoc('core.time', 5);
  Object.assign(game.users.getName('Anna'), { role: 2, flags: { dice: { a: 2 } } });
  const restore = Importer.analyze(backup);
  assert.deepEqual(defaultKeys(restore), new Set(['core.time', 'dice.rule']));
  assert.ok(restore.players[0].differences.every((d) => d.isSelected));
});

test('merging keeps modules and compendiums that only exist here, replacing drops them', () => {
  world.register('core.moduleConfiguration', { scope: 'world', default: { here: true, both: true } });
  world.register('core.compendiumConfiguration', { scope: 'world', default: { 'here.x': { locked: true }, 'both.x': { locked: true } } });
  const raw = file([
    setting('core.moduleConfiguration', { both: false, there: true }, 'world'),
    setting('core.compendiumConfiguration', { 'both.x': { locked: false } }, 'world'),
  ]);
  const values = (options) => {
    const analysis = Importer.analyze(raw, options);
    const plan = Importer.buildPlan(analysis, { keys: defaultKeys(analysis) });
    return Object.fromEntries(plan.settings.map((s) => [s.key.slice(5), JSON.parse(s.value)]));
  };
  assert.deepEqual(values(), {
    moduleConfiguration: { here: true, both: false, there: true },
    compendiumConfiguration: { 'here.x': { locked: true }, 'both.x': { locked: false } },
  });
  assert.deepEqual(values({ merge: false }), {
    moduleConfiguration: { both: false, there: true },
    compendiumConfiguration: { 'both.x': { locked: false } },
  });
  assert.equal(Importer.analyze({ ...raw, purpose: 'backup' }).merge, false);
});

test('merging makes a module list without news unchanged', () => {
  world.register('core.moduleConfiguration', { scope: 'world', default: { here: true, both: true } });
  const raw = file([setting('core.moduleConfiguration', { both: true }, 'world')]);
  assert.equal(findRow(Importer.analyze(raw), 'core.moduleConfiguration').isChanged, false);
  assert.equal(findRow(Importer.analyze(raw, { merge: false }), 'core.moduleConfiguration').isChanged, true);
});

test('players are matched by choice, then by name, and never twice', () => {
  world.addUser({ name: 'Anna' });
  world.addUser({ name: 'GM Nik' });
  const raw = file([], { players: ['Nik', 'Anna', ' anna ', 'Bob'].map((name) => ({ name, core: { color: '#ff0000' } })) });
  const matched = (playerMatches) => Importer.analyze(raw, { playerMatches }).players.map((p) => p.name);
  assert.deepEqual(matched(), [null, 'Anna', null, null]);
  assert.deepEqual(matched(new Map([[0, 'user-GM Nik'], [1, null]])), ['GM Nik', null, 'Anna', null]);
  assert.deepEqual(matched(new Map([[0, 'user-Anna']])), ['Anna', null, null, null]);

  const analysis = Importer.analyze(raw, { playerMatches: new Map([[0, 'user-GM Nik']]) });
  const plan = Importer.buildPlan(analysis, { keys: new Set(), playerChanges: new Set(['user-GM Nik.core.color']) });
  assert.deepEqual(plan.players, [{ id: 'user-GM Nik', name: 'GM Nik', changes: { color: '#ff0000' } }]);
});

test('renamed players are recognized in the same world only', () => {
  world.addUser({ name: 'Anna new', id: 'a1' });
  const raw = (worldId) => file([], { generator: { worldId }, players: [{ id: 'a1', name: 'Anna', core: { role: 2 } }] });
  assert.equal(Importer.analyze(raw('target-world')).players[0].name, 'Anna new');
  assert.equal(Importer.analyze(raw('other')).players[0].name, null);
});

test('your own role stays locked when another player is matched to you', () => {
  const analysis = Importer.analyze(file([], { players: [{ name: 'Nik', core: { role: 1 } }] }),
    { playerMatches: new Map([[0, world.self.id]]) });
  assert.equal(analysis.players[0].differences[0].lock, LOCK.OWN_ROLE);
});

test('private data is recognized by name and only if it is filled in', () => {
  const yes = [
    ['openAiApiKey', 'sk-1'], ['apikey', 'x'], ['API_KEY', 'x'], ['ftp-password', 'x'], ['accessToken', 'x'], ['clientSecret', 'x'],
    ['config', { server: { password: 'x' } }], ['apiKeys', { openai: 'x' }], ['webhooks', [{ url: 'x' }]],
  ];
  const no = [
    ['apiKey', ''], ['showPassword', true], ['token', 'x'], ['tokenSize', 'x'], ['hideSecretDoors', 'gm'], ['keybinding', 'x'],
    ['config', { password: null }], ['nothing', null],
  ];
  for (const [name, value] of yes) assert.equal(isSensitive(name, value), true, name);
  for (const [name, value] of no) assert.equal(isSensitive(name, value), false, name);
});

test('settings with private data are not ticked for export', () => {
  world.addModule('ai');
  world.register('ai.apiKey', { scope: 'client', default: 'sk-1' });
  world.register('ai.model', { scope: 'client', default: 'x' });
  const rows = DataHelper.scanExportData().groups.find((g) => g.id === 'ai').settings;
  assert.deepEqual(rows.map((s) => [s.key, s.isSensitive, s.defaultSelected]), [['ai.apiKey', true, false], ['ai.model', false, true]]);
});

test('data model settings are compared with their complete default value', () => {
  const cast = (value) => ({ size: 1, color: 'red', ...value });
  world.addModule('dice');
  world.register('dice.untouched', { scope: 'client', default: {}, cast });
  world.local.set('dice.untouched', JSON.stringify(cast({})));
  world.register('dice.changed', { scope: 'client', default: {}, cast });
  world.local.set('dice.changed', JSON.stringify(cast({ size: 2 })));
  const rows = DataHelper.scanExportData().groups.find((g) => g.id === 'dice').settings;
  assert.deepEqual(rows.map((s) => [s.key, s.isDefault]), [['dice.changed', false], ['dice.untouched', true]]);
});

test('settings of modules that opted out are locked on import', () => {
  world.addModule('shy', true, { noCopyEnvironmentSettings: true });
  const row = findRow(Importer.analyze(file([setting('shy.x', 1, 'world')])), 'shy.x');
  assert.deepEqual([row.lock, row.isSelected], [LOCK.OPT_OUT, false]);
});
