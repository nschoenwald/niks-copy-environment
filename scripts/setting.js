import { name as moduleName } from './config.js';

/**
 * Reading, comparing and displaying setting values.
 */

/**
 * Read the configured maximum diff display length.
 * @returns {number} 0 means "no limit".
 */
export function getMaxDiffLength() {
  const value = Number(game.settings.get(moduleName, 'diff-length'));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Parse a JSON string, returning the raw input if it is not valid JSON.
 * @param {*} value
 * @returns {*}
 */
export function parseJSON(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Normalize a value to its plain JSON representation (e.g. DataModel instances, Color objects),
 * which is the same form in which the value was exported.
 * @param {*} value
 * @returns {*}
 */
export function toPlainJSON(value) {
  if (value === undefined) return undefined;
  const json = JSON.stringify(value);
  return json === undefined ? undefined : JSON.parse(json);
}

/**
 * Normalize a user color to a css string so Color objects and hex strings compare equal.
 * @param {*} c
 * @returns {*}
 */
export function normalizeColor(c) {
  try {
    return c ? (foundry.utils.Color.from(c)?.css ?? c) : c;
  } catch {
    return c?.css ?? c;
  }
}

/**
 * Get the stored document of a world or user setting.
 * @param {string} key
 * @param {string|null} scope  User settings are looked up for the current user
 * @returns {Setting|undefined}
 */
export function getSettingDocument(key, scope) {
  const userId = scope === CONST.SETTING_SCOPES.USER ? game.user.id : null;
  return game.settings.storage.get('world')?.getSetting(key, userId);
}

/**
 * Read the current value of a setting, whether or not it is registered.
 * @param {string} key
 * @param {string|null} scope  Only used for settings that aren't registered
 * @returns {*} The plain value, or undefined if nothing is stored
 */
export function readCurrentValue(key, scope) {
  const config = game.settings.settings.get(key);
  if (config) {
    try {
      return toPlainJSON(game.settings.get(config.namespace, config.key));
    } catch (e) {
      console.error('Copy Environment | Could not read current setting value:', key, e);
      return undefined;
    }
  }
  if (scope === CONST.SETTING_SCOPES.CLIENT) {
    return parseJSON(game.settings.storage.get('client')?.getItem(key) ?? undefined);
  }
  return toPlainJSON(getSettingDocument(key, scope)?.value);
}

/**
 * Is this the default value of a registered setting?
 * The default is cast to the type of the setting first, like Foundry does when nothing is stored. The registered default
 * of a data model is often just an empty object.
 * @param {object} config  The registered setting configuration
 * @param {*} value        The current value
 * @returns {boolean}
 */
export function isDefaultValue(config, value) {
  if (value === config.default) return true;
  try {
    const key = `${config.namespace}.${config.key}`;
    const defaultValue = new foundry.documents.Setting.implementation({ key, value: config.default }).value;
    return foundry.utils.equals(toPlainJSON(value), toPlainJSON(defaultValue));
  } catch {
    return false;
  }
}

/**
 * Do two plain values of a setting mean the same?
 * @param {string} key
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
export function isSameValue(key, a, b) {
  if (key === 'core.moduleConfiguration') {
    // A module that is listed as disabled is the same as a module that isn't listed.
    const enabled = (value) => Object.keys(value ?? {}).filter((id) => value[id]).sort();
    return foundry.utils.equals(enabled(a), enabled(b));
  }
  return foundry.utils.equals(a, b);
}

/**
 * Format a value for display.
 * @param {*} value
 * @param {number} [maxLength]  0 for unlimited
 * @returns {string}
 */
export function toDisplayString(value, maxLength = 0) {
  const str = JSON.stringify(value);
  if (str === undefined) return '—';
  return maxLength && str.length > maxLength ? `${str.substring(0, maxLength)}...` : str;
}
