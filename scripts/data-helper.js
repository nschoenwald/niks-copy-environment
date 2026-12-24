import { name as moduleName, log } from './config.js';
import { isSensitive } from './sensitive.js';
import { getSettingDocument, isDefaultValue, normalizeColor, toPlainJSON } from './setting.js';

export const MODULE_STATUS = Object.freeze({
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  ORPHANED: 'orphaned',
  MISSING: 'missing',
  CORE: 'core',
  SYSTEM: 'system',
});

/**
 * Version of the export file format.
 * 1: flat array (Forien's Copy Environment). 2: structured object. 3: every setting also stores its scope.
 * @type {number}
 */
export const FILE_VERSION = 3;

const GROUP_ORDER = {
  [MODULE_STATUS.CORE]: 1,
  [MODULE_STATUS.SYSTEM]: 2,
  [MODULE_STATUS.ACTIVE]: 3,
  [MODULE_STATUS.INACTIVE]: 4,
  [MODULE_STATUS.ORPHANED]: 5,
  [MODULE_STATUS.MISSING]: 5,
};

/**
 * Sort comparator for setting groups: Core, System, Active, Inactive, Orphaned/Missing, then by title.
 */
export function compareGroups(a, b) {
  const diff = (GROUP_ORDER[a.type] || 99) - (GROUP_ORDER[b.type] || 99);
  if (diff !== 0) return diff;
  return a.title.localeCompare(b.title);
}

/**
 * Format the authors of a package as a comma separated string.
 * @param {object} pkg  A system or module package
 * @returns {string}
 */
export function formatAuthors(pkg) {
  const authors = Array.from(pkg?.authors ?? [])
    .map((a) => (typeof a === 'string' ? a : a?.name))
    .filter(Boolean);
  return Array.from(new Set(authors)).join(', ');
}

export default class DataHelper {
  /**
   * Settings that are neither exported nor imported: deprecated core settings, and this module's own memory of
   * import choices.
   */
  static IGNORED_SETTINGS = new Set([
    'core.gridTemplates',
    'core.coneTemplateType',
    `${moduleName}.selected-properties`,
    `${moduleName}.import-choices`,
  ]);

  static DEFAULT_UNCHECKED_SETTINGS = new Set([
    'core.time',
    'pf2e.worldClock.worldCreatedOn',
    'dnd5e.systemMigrationVersion',
    'dnd5e.firstRun',
  ]);

  /**
   * Describe the package that owns a setting namespace.
   * @param {string} namespace
   * @param {string} unknownType   Status used when no installed package matches the namespace
   * @returns {{id: string, title: string, version: string, type: string, optOut: boolean}}
   */
  static describeNamespace(namespace, unknownType) {
    if (namespace === 'core') {
      return { id: namespace, title: 'Foundry Virtual Tabletop Core', version: game.version, type: MODULE_STATUS.CORE, optOut: false };
    }
    if (namespace === game.system.id) {
      return { id: namespace, title: game.system.title || namespace, version: game.system.version || '', type: MODULE_STATUS.SYSTEM, optOut: false };
    }
    const mod = game.modules.get(namespace);
    if (mod) {
      return {
        id: namespace,
        title: mod.title || namespace,
        version: mod.version || '',
        type: mod.active ? MODULE_STATUS.ACTIVE : MODULE_STATUS.INACTIVE,
        optOut: Boolean(mod.flags?.noCopyEnvironmentSettings),
      };
    }
    return { id: namespace, title: namespace, version: '', type: unknownType, optOut: false };
  }

  /**
   * Scans current world and client environment to prepare groups for the Exporter app.
   */
  static scanExportData() {
    const worldStorage = game.settings.storage.get('world');
    const groups = new Map();

    const getOrCreateGroup = (namespace) => {
      let group = groups.get(namespace);
      if (!group) {
        group = {
          ...this.describeNamespace(namespace, MODULE_STATUS.ORPHANED),
          settings: [],
        };
        groups.set(namespace, group);
      }
      return group;
    };

    // 1. Process all registered settings
    for (const [key, config] of game.settings.settings.entries()) {
      if (this.IGNORED_SETTINGS.has(key)) continue;

      const group = getOrCreateGroup(config.namespace);
      if (group.optOut) continue;

      let value;
      try {
        value = game.settings.get(config.namespace, config.key);
      } catch (e) {
        log(false, `Could not retrieve setting ${key}:`, e);
        continue;
      }

      const sensitive = this.#isSensitiveSetting(key, value);
      group.settings.push({
        key,
        isSensitive: sensitive,
        name: config.name ? game.i18n.localize(config.name) : config.key,
        hint: config.hint ? game.i18n.localize(config.hint) : '',
        scope: config.scope,
        isDefault: isDefaultValue(config, value),
        defaultSelected: !sensitive && !this.DEFAULT_UNCHECKED_SETTINGS.has(key) && (group.type !== MODULE_STATUS.INACTIVE),
      });
    }

    // 2. Scan world storage for orphaned world settings that aren't registered in game.settings.settings.
    // User-scoped Setting documents of every user also live in this collection, so skip those.
    if (worldStorage) {
      const seen = new Set();
      for (const settingDoc of worldStorage) {
        const key = settingDoc.key;
        if (!key || settingDoc.user || seen.has(key)) continue;
        if (game.settings.settings.has(key) || this.IGNORED_SETTINGS.has(key)) continue;
        seen.add(key);

        const [namespace] = key.split('.');
        const group = getOrCreateGroup(namespace);
        if (group.optOut) continue;

        group.settings.push({
          key,
          isSensitive: this.#isSensitiveSetting(key, settingDoc.value),
          name: key,
          hint: game.i18n.localize(group.type === MODULE_STATUS.ORPHANED
            ? 'niks-copy-environment.export.orphanedHint'
            : 'niks-copy-environment.export.unregisteredHint'),
          scope: 'world',
          isDefault: false,
          defaultSelected: false,
        });
      }
    }

    const sortedGroups = Array.from(groups.values()).filter((g) => g.settings.length > 0);
    for (const group of sortedGroups) {
      group.settings.sort((a, b) => a.key.localeCompare(b.key));
    }
    sortedGroups.sort(compareGroups);

    const players = game.users.map((u) => ({
      id: u.id,
      name: u.name,
      isSensitive: isSensitive('', toPlainJSON(u.flags)),
      roleName: u.roleLabel,
      color: normalizeColor(u.color),
    }));

    const compendiumFoldersCount = game.folders.filter((f) => f.type === 'Compendium').length;

    return {
      groups: sortedGroups,
      players,
      compendiumFoldersCount,
    };
  }

  static #isSensitiveSetting(key, value) {
    try {
      return isSensitive(key.split('.').slice(1).join('.'), toPlainJSON(value));
    } catch {
      return false;
    }
  }

  /**
   * Generates the export payload from user selections.
   */
  static buildExportPayload({ selectedKeys = new Set(), selectedPlayerIds = new Set(), includeCompendiumFolders = true }) {
    const settings = [];
    for (const key of selectedKeys) {
      if (this.IGNORED_SETTINGS.has(key)) continue;

      const config = game.settings.settings.get(key);
      const scope = config?.scope ?? CONST.SETTING_SCOPES.WORLD;
      let value;
      try {
        value = JSON.stringify(config
          ? game.settings.get(config.namespace, config.key)
          : getSettingDocument(key, scope)?.value);
      } catch (e) {
        console.error(`Copy Environment | Could not export setting ${key}:`, e);
      }
      if (value !== undefined) settings.push({ key, scope, value });
    }

    const players = game.users
      .filter((u) => selectedPlayerIds.has(u.id))
      .map((user) => ({
        id: user.id,
        name: user.name,
        core: {
          avatar: user._source.avatar,
          color: normalizeColor(user.color),
          permissions: toPlainJSON(user.permissions),
          role: user.role,
        },
        flags: toPlainJSON(user.flags),
      }));

    return this.buildFile({ settings, players, includeCompendiumFolders });
  }

  /**
   * Wrap settings and players in the export file format.
   * @param {object} data
   * @param {{key: string, scope: string, value: string}[]} data.settings  Values are JSON strings
   * @param {object[]} data.players
   * @param {boolean} data.includeCompendiumFolders
   * @param {'export'|'backup'} [data.purpose]
   * @returns {object}
   */
  static buildFile({ settings, players, includeCompendiumFolders, purpose = 'export' }) {
    const system = game.system;
    return {
      version: FILE_VERSION,
      purpose,
      generator: {
        module: moduleName,
        version: game.modules.get(moduleName)?.version,
        coreVersion: game.version,
        system: {
          id: system.id,
          version: system.version,
          title: system.title,
          author: formatAuthors(system),
        },
        exportedAt: new Date().toISOString(),
        worldId: game.world.id,
      },
      // Modules list for environment reference
      modules: game.modules.map((m) => ({
        id: m.id,
        title: m.title,
        version: m.version,
        active: m.active,
        authors: formatAuthors(m),
        manifest: m.manifest,
      })),
      settings,
      players,
      supportingData: {
        compendiumFolders: includeCompendiumFolders
          ? game.folders.filter((f) => f.type === 'Compendium').map((f) => f.toObject())
          : [],
      },
    };
  }
}
