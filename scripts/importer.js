import { name as moduleName, log } from './config.js';
import DataHelper, { FILE_VERSION, MODULE_STATUS, compareGroups } from './data-helper.js';
import {
  getMaxDiffLength,
  getSettingDocument,
  isSameValue,
  normalizeColor,
  parseJSON,
  readCurrentValue,
  toDisplayString,
  toPlainJSON,
} from './setting.js';

/**
 * Importing works in separate steps, and only the last one writes anything:
 * 1. parseFile: validate the file and bring every supported format into the same shape.
 * 2. analyze: compare the file with this world for the import dialog.
 * 3. buildPlan: turn the selection into the exact list of changes.
 * 4. buildBackup: export file with the current values of everything in the plan.
 * 5. execute: write the plan.
 */

/** Marker type for the supporting data entry of legacy (v1) flat array exports. */
const SUPPORTING_DATA_TYPE = '_supportingDataType';

/**
 * World settings that hold one entry per module or compendium. Merging keeps the entries that only exist in this world.
 */
const MERGEABLE_SETTINGS = new Set(['core.moduleConfiguration', 'core.compendiumConfiguration']);

const COMPENDIUM_CONFIGURATION = 'core.compendiumConfiguration';

/** Fields of the `core` block of a player that can be imported. */
const PLAYER_FIELDS = ['avatar', 'color', 'permissions', 'role'];

/** Player fields that decide what a user may do. They are never ticked by default. */
const ACCESS_FIELDS = new Set(['permissions', 'role']);

/** Why an entry can't be imported. The values are localization keys below `import.locks`. */
export const LOCK = Object.freeze({
  PERMISSION: 'permission',
  OWN_ROLE: 'ownRole',
  INVALID: 'invalid',
  OPT_OUT: 'optOut',
});

/** The avatar is read from the source, because the prepared value falls back to the image of the user's character. */
const readPlayerField = (user, field) => (field === 'avatar' ? user._source.avatar : user[field]);

/** An error with a message that is meant for the user. */
export class ImportError extends Error {}

export default class Importer {
  /* -------------------------------------------- */
  /*  1. Parse                                    */
  /* -------------------------------------------- */

  /**
   * Validate the content of an import file and normalize it.
   * @param {*} raw  The parsed JSON of the file
   * @returns {{settings: {key: string, scope: string|null, value: string}[], players: object[],
   *   compendiumFolders: object[], isBackup: boolean, worldId: string|null}}
   * @throws {ImportError}
   */
  static parseFile(raw) {
    let settings = [];
    let players = [];
    let supportingData = {};

    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === SUPPORTING_DATA_TYPE) Object.assign(supportingData, item.value);
        else if (item.key) settings.push(item);
        else if (item.name && (item.core || item.flags)) players.push(item);
      }
    } else if (raw && typeof raw === 'object') {
      if (raw.version > FILE_VERSION) {
        throw new ImportError(game.i18n.localize('niks-copy-environment.import.newerFileError'));
      }
      if (Array.isArray(raw.settings)) settings = raw.settings;
      if (Array.isArray(raw.players)) players = raw.players;
      supportingData = raw.supportingData ?? {};
    }

    const scopes = Object.values(CONST.SETTING_SCOPES);
    const settingsByKey = new Map();
    for (const item of settings) {
      if (typeof item?.key !== 'string' || !/^[^.]+\../.test(item.key) || item.value === undefined) continue;
      if (DataHelper.IGNORED_SETTINGS.has(item.key)) continue;
      settingsByKey.set(item.key, {
        key: item.key,
        scope: scopes.includes(item.scope) ? item.scope : null,
        value: this.#toJSONString(item.value),
      });
    }
    players = players.filter((p) => typeof p?.name === 'string' && p.name);

    if (!settingsByKey.size && !players.length) {
      throw new ImportError(game.i18n.localize('niks-copy-environment.import.invalidFileError'));
    }

    return {
      settings: Array.from(settingsByKey.values()),
      players,
      compendiumFolders: Array.isArray(supportingData.compendiumFolders) ? supportingData.compendiumFolders : [],
      isBackup: raw.purpose === 'backup',
      worldId: raw.generator?.worldId ?? null,
    };
  }

  /** Files before version 3 contain unserialized values for settings of uninstalled modules. */
  static #toJSONString(value) {
    if (typeof value === 'string') {
      try {
        JSON.parse(value);
        return value;
      } catch {
        // Plain text, serialized below
      }
    }
    return JSON.stringify(value);
  }

  /* -------------------------------------------- */
  /*  2. Analyze                                  */
  /* -------------------------------------------- */

  /**
   * Compare the content of an import file with this world.
   * @param {*} raw  The parsed JSON of the file
   * @param {object} [options]
   * @param {boolean} [options.merge]  Keep modules and compendiums that only exist in this world.
   *                                   Default: true, except for backups, which restore the exact lists
   * @param {Map<number, string|null>} [options.playerMatches]  User ids chosen for players of the file, by their index.
   *                                                            null skips the player
   * @returns {object}
   */
  static analyze(raw, { merge, playerMatches = new Map() } = {}) {
    const file = this.parseFile(raw);
    merge ??= !file.isBackup;
    const maxLength = getMaxDiffLength();
    const choices = file.isBackup ? {} : (game.settings.get(moduleName, 'import-choices') ?? {});
    const groups = new Map();

    for (const { key, scope: fileScope, value: fileValue } of file.settings) {
      const [namespace] = key.split('.');
      let group = groups.get(namespace);
      if (!group) {
        group = {
          ...DataHelper.describeNamespace(namespace, MODULE_STATUS.MISSING),
          settings: [],
          hasChanges: false,
        };
        groups.set(namespace, group);
      }

      const scope = this.#resolveScope(key, fileScope);
      const oldValue = readCurrentValue(key, scope);
      const newValue = this.#mergeValue(key, oldValue, parseJSON(fileValue), merge);
      const value = MERGEABLE_SETTINGS.has(key) ? JSON.stringify(newValue) : fileValue;
      const isChanged = !isSameValue(key, oldValue, newValue);
      let lock = null;
      if (isChanged) lock = group.optOut ? LOCK.OPT_OUT : this.#getSettingLock(key, scope, value);
      if (isChanged) group.hasChanges = true;

      const isDefaultSelected = isChanged && !lock && (file.isBackup || (
        scope !== null
        && group.type !== MODULE_STATUS.MISSING
        && !DataHelper.DEFAULT_UNCHECKED_SETTINGS.has(key)
      ));

      group.settings.push({
        key,
        scope,
        value,
        isChanged,
        lock,
        isMissing: group.type === MODULE_STATUS.MISSING,
        isDefaultSelected,
        isSelected: isChanged && !lock && (choices[key] ?? isDefaultSelected),
        isDisabled: !isChanged || Boolean(lock),
        oldString: toDisplayString(oldValue, maxLength),
        newString: toDisplayString(newValue, maxLength),
      });
    }

    const matches = this.#matchPlayers(file, playerMatches);
    const players = file.players.map((player, index) => {
      const user = matches.get(index);
      return {
        index,
        sourceName: player.name,
        id: user?.id ?? null,
        name: user?.name ?? null,
        differences: user ? this.#comparePlayer(user, player, { maxLength, isBackup: file.isBackup }) : [],
      };
    });

    return {
      file,
      merge,
      canMerge: file.settings.some((s) => MERGEABLE_SETTINGS.has(s.key)),
      groups: Array.from(groups.values()).sort(compareGroups),
      players,
    };
  }

  static #mergeValue(key, oldValue, newValue, merge) {
    const isObject = (value) => foundry.utils.getType(value) === 'Object';
    if (!merge || !MERGEABLE_SETTINGS.has(key) || !isObject(oldValue) || !isObject(newValue)) return newValue;
    return { ...oldValue, ...newValue };
  }

  /**
   * Assign every player of the file to at most one user of this world.
   * Choices come first, then the same user in the same world, then the same name.
   * @param {object} file
   * @param {Map<number, string|null>} choices
   * @returns {Map<number, User>}
   */
  static #matchPlayers(file, choices) {
    const matches = new Map();
    const used = new Set();
    const assign = (index, user) => {
      if (!user || used.has(user.id)) return;
      matches.set(index, user);
      used.add(user.id);
    };
    const assignOpen = (find) => file.players.forEach((player, index) => {
      if (!choices.has(index) && !matches.has(index)) assign(index, find(player));
    });

    for (const [index, id] of choices) assign(index, id ? game.users.get(id) : null);
    if (file.worldId === game.world.id) assignOpen((player) => game.users.get(player.id));
    assignOpen((player) => game.users.getName(player.name));
    const simplify = (name) => name.trim().toLowerCase();
    assignOpen((player) => game.users.find((u) => simplify(u.name) === simplify(player.name)));
    return matches;
  }

  /**
   * Find out where a setting is stored.
   * Settings of inactive modules aren't registered, so their scope has to come from the file.
   * @returns {string|null} null if the scope is unknown
   */
  static #resolveScope(key, fileScope) {
    const registered = game.settings.settings.get(key)?.scope;
    if (registered) return registered;
    if (fileScope) return fileScope;
    return getSettingDocument(key, CONST.SETTING_SCOPES.WORLD) ? CONST.SETTING_SCOPES.WORLD : null;
  }

  /** Check up front what the server would reject, since one rejected entry stops the whole import. */
  static #getSettingLock(key, scope, value) {
    if (scope === CONST.SETTING_SCOPES.CLIENT || scope === CONST.SETTING_SCOPES.USER) return null;
    if (game.user.hasRole('GAMEMASTER')) return null;
    try {
      const existing = getSettingDocument(key, scope);
      const doc = existing ?? new foundry.documents.Setting.implementation({ key, value });
      return doc.canUserModify(game.user, existing ? 'update' : 'create', { value }) ? null : LOCK.PERMISSION;
    } catch {
      return LOCK.INVALID;
    }
  }

  static #comparePlayer(user, player, { maxLength, isBackup }) {
    const differences = [];
    const add = (type, field, oldValue, newValue) => {
      const value = toPlainJSON(newValue);
      const lock = this.#getPlayerLock(user, type, field, value);
      differences.push({
        id: `${user.id}.${type}.${field}`,
        type,
        field,
        value,
        lock,
        isDisabled: Boolean(lock),
        isSelected: !lock && (isBackup || type === 'flag' || !ACCESS_FIELDS.has(field)),
        oldString: toDisplayString(oldValue, maxLength),
        newString: toDisplayString(value, maxLength),
      });
    };

    const core = player.core ?? {};
    for (const field of PLAYER_FIELDS) {
      if (core[field] === undefined) continue;
      const normalize = field === 'color' ? normalizeColor : toPlainJSON;
      const oldValue = normalize(readPlayerField(user, field));
      const newValue = normalize(core[field]);
      if (!foundry.utils.equals(oldValue, newValue)) add('core', field, oldValue, newValue);
    }

    const flags = toPlainJSON(user.flags) ?? {};
    for (const [scope, value] of Object.entries(foundry.utils.diffObject(flags, player.flags ?? {}))) {
      add('flag', scope, flags[scope], value);
    }
    return differences;
  }

  static #getPlayerLock(user, type, field, value) {
    // Changing your own role logs you out, and a GM could lock themself out of the world.
    if (type === 'core' && field === 'role' && user.id === game.user.id) return LOCK.OWN_ROLE;
    const changes = type === 'flag' ? { flags: { [field]: value } } : { [field]: value };
    if (!user.canUserModify(game.user, 'update', changes)) return LOCK.PERMISSION;
    try {
      user.validate({ changes: foundry.utils.deepClone(changes), fallback: false });
    } catch {
      return LOCK.INVALID;
    }
    return null;
  }

  /* -------------------------------------------- */
  /*  3. Plan                                     */
  /* -------------------------------------------- */

  /**
   * Turn the selection into the exact list of changes. Doesn't write anything.
   * @param {object} analysis                Result of {@link Importer.analyze}
   * @param {object} selection
   * @param {Set<string>} selection.keys     Selected setting keys
   * @param {Set<string>} [selection.playerChanges]  Ids of the selected player changes
   * @returns {object}
   */
  static buildPlan(analysis, { keys, playerChanges = new Set() }) {
    const plan = { settings: [], folders: [], players: [], missingCount: 0, unknownScopeCount: 0 };

    for (const setting of analysis.groups.flatMap((g) => g.settings)) {
      if (!keys.has(setting.key) || setting.isDisabled) continue;
      if (setting.isMissing) plan.missingCount++;
      else if (setting.scope === null) plan.unknownScopeCount++;

      const { key } = setting;
      const scope = setting.scope ?? CONST.SETTING_SCOPES.WORLD;
      let { value } = setting;
      if (key === COMPENDIUM_CONFIGURATION) {
        const remapped = this.remapCompendiumConfiguration(value, analysis.file);
        value = remapped.value;
        plan.folders = remapped.folders;
      }
      plan.settings.push({ key, scope, value });
    }

    for (const player of analysis.players) {
      const changes = {};
      for (const diff of player.differences) {
        if (diff.lock || !playerChanges.has(diff.id)) continue;
        if (diff.type === 'flag') (changes.flags ??= {})[diff.field] = diff.value;
        else changes[diff.field] = diff.value;
      }
      if (!foundry.utils.isEmpty(changes)) plan.players.push({ id: player.id, name: player.name, changes });
    }

    const count = (scope) => plan.settings.filter((s) => s.scope === scope).length;
    plan.counts = {
      world: count(CONST.SETTING_SCOPES.WORLD),
      user: count(CONST.SETTING_SCOPES.USER),
      client: count(CONST.SETTING_SCOPES.CLIENT),
      folders: plan.folders.length,
      players: plan.players.length,
    };
    plan.isEmpty = !plan.settings.length && !plan.players.length;
    // Changes that other connected players only see after a reload
    plan.affectsOthers = plan.counts.world > 0 || plan.players.some((p) => p.id !== game.user.id);
    return plan;
  }

  /**
   * The Compendium Configuration setting maps compendiums to folders, and folder IDs differ between worlds.
   * Keep existing folder mappings and collect the missing folders that have to be created.
   * @param {string} value  The imported setting value (JSON string)
   * @param {object} file   Result of {@link Importer.parseFile}
   * @returns {{value: string, folders: object[]}}
   */
  static remapCompendiumConfiguration(value, { compendiumFolders = [], worldId = null } = {}) {
    const configuration = parseJSON(value);
    if (!configuration || typeof configuration !== 'object') return { value, folders: [] };

    const current = game.settings.get('core', 'compendiumConfiguration') ?? {};
    const isSameWorld = worldId === game.world.id;
    const created = new Map();

    // Returns the usable folder ID, or null if the folder neither exists nor can be created
    const ensureFolder = (id, ancestors = new Set()) => {
      if (!id) return null;
      if (created.has(id) || game.folders.get(id)) return id;
      const data = compendiumFolders.find((f) => f?._id === id);
      if (!data || ancestors.has(id)) return null;
      const folder = ensureFolder(data.folder, new Set(ancestors).add(id));
      created.set(id, { ...data, folder });
      return id;
    };

    for (const [pack, config] of Object.entries(configuration)) {
      if (!config || typeof config !== 'object') continue;
      const currentFolder = current[pack]?.folder;
      if (!isSameWorld && currentFolder && game.folders.get(currentFolder)) config.folder = currentFolder;
      else if (config.folder) config.folder = ensureFolder(config.folder);
    }
    return { value: JSON.stringify(configuration), folders: Array.from(created.values()) };
  }

  /* -------------------------------------------- */
  /*  4. Backup                                   */
  /* -------------------------------------------- */

  /**
   * Build an export file with the current values of everything the plan changes.
   * Settings without a stored value can't be part of it.
   * @param {object} plan
   * @returns {object}
   */
  static buildBackup(plan) {
    const settings = [];
    for (const { key, scope } of plan.settings) {
      const value = JSON.stringify(readCurrentValue(key, scope));
      if (value !== undefined) settings.push({ key, scope, value });
    }

    const players = plan.players.map(({ id, name, changes }) => {
      const user = game.users.get(id);
      const { flags, ...core } = changes;
      return {
        id,
        name,
        core: Object.fromEntries(Object.keys(core).map((field) => [
          field,
          field === 'color' ? normalizeColor(user.color) : toPlainJSON(readPlayerField(user, field)) ?? null,
        ])),
        flags: Object.fromEntries(Object.keys(flags ?? {})
          .filter((scope) => user.flags[scope] !== undefined)
          .map((scope) => [scope, toPlainJSON(user.flags[scope])])),
      };
    });

    return DataHelper.buildFile({
      settings,
      players,
      includeCompendiumFolders: plan.settings.some((s) => s.key === COMPENDIUM_CONFIGURATION),
      purpose: 'backup',
    });
  }

  /* -------------------------------------------- */
  /*  5. Execute                                  */
  /* -------------------------------------------- */

  /**
   * Write the plan. Everything stored on the server goes into one batch, which the server checks completely before it
   * writes anything. Browser settings follow only if that worked.
   * @param {object} plan
   * @returns {Promise<{failedClientKeys: string[]}>}
   * @throws {ImportError}
   */
  static async execute(plan) {
    const requests = this.buildRequests(plan);
    if (requests.length) {
      log(true, `Importing ${plan.settings.length} settings and ${plan.players.length} players.`);
      // Sent directly instead of through foundry.documents.modifyBatch, so that the onChange handlers of all imported
      // settings don't run in this client right before it reloads.
      const response = await foundry.helpers.SocketInterface.dispatch('modifyDocumentBatch', requests);
      const results = response?.results ?? [];
      const error = results.find((r) => r.error)?.error;
      if (error) {
        const isPartial = results.some((r) => !r.error && !r.operation?.dryRun);
        throw new ImportError(game.i18n.format(
          `niks-copy-environment.import.${isPartial ? 'partialError' : 'rejectedError'}`,
          { error: error.message },
        ));
      }
    }

    const failedClientKeys = [];
    const clientStorage = game.settings.storage.get('client');
    for (const { key, scope, value } of plan.settings) {
      if (scope !== CONST.SETTING_SCOPES.CLIENT) continue;
      try {
        clientStorage.setItem(key, value);
      } catch (e) {
        console.error(`Copy Environment | Could not save browser setting ${key}:`, e);
        failedClientKeys.push(key);
      }
    }
    return { failedClientKeys };
  }

  /**
   * Build the document requests of a plan.
   * @param {object} plan
   * @returns {object[]}
   */
  static buildRequests(plan) {
    const creates = [];
    const updates = [];
    for (const { key, scope, value } of plan.settings) {
      if (scope === CONST.SETTING_SCOPES.CLIENT) continue;
      const existing = getSettingDocument(key, scope);
      if (existing?._id) updates.push({ _id: existing._id, value });
      else creates.push({ key, value, user: scope === CONST.SETTING_SCOPES.USER ? game.user.id : null });
    }
    const users = plan.players.map(({ id, changes }) => ({ _id: id, ...changes }));

    const requests = [];
    if (plan.folders.length) {
      requests.push({ type: 'Folder', action: 'create', operation: { data: plan.folders, keepId: true } });
    }
    if (creates.length) requests.push({ type: 'Setting', action: 'create', operation: { data: creates } });
    if (updates.length) requests.push({ type: 'Setting', action: 'update', operation: { updates } });
    if (users.length) requests.push({ type: 'User', action: 'update', operation: { updates: users } });
    return requests;
  }

  /* -------------------------------------------- */
  /*  Remembered choices                          */
  /* -------------------------------------------- */

  /**
   * Remember where the selection differs from the defaults. Entries that couldn't be chosen are left as they were.
   * @param {object} analysis
   * @param {Set<string>} keys  Selected setting keys
   */
  static async rememberChoices(analysis, keys) {
    if (analysis.file.isBackup) return;
    const choices = { ...game.settings.get(moduleName, 'import-choices') };
    for (const setting of analysis.groups.flatMap((g) => g.settings)) {
      if (setting.isDisabled) continue;
      const isSelected = keys.has(setting.key);
      if (isSelected === setting.isDefaultSelected) delete choices[setting.key];
      else choices[setting.key] = isSelected;
    }
    await game.settings.set(moduleName, 'import-choices', choices);
  }
}
