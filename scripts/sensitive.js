/**
 * Recognize settings that may contain passwords, API keys or similar, by the names of the setting and its fields.
 */

/** Matched against names split into lower case words, e.g. "openAiApiKey" becomes "open ai api key". */
const SENSITIVE_NAME = new RegExp([
  '\\b(passwords?|passwd|passphrase|credentials?|webhooks?)\\b',
  '\\b(api|access|private|secret|auth|encryption|license) ?keys?\\b',
  '\\b(client|api|app|shared) secrets?\\b|^secrets?$',
  // A plain "token" is almost always a token on the canvas
  '\\b(auth|access|api|bearer|refresh|session|bot|login|oauth|id) tokens?\\b',
].join('|'));

const toWords = (name) => name
  .replace(/([a-z\d])([A-Z])/g, '$1 $2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .replace(/[^A-Za-z\d]+/g, ' ')
  .trim()
  .toLowerCase();

/**
 * Could this value be private? Only filled-in text counts, so switches like "showPassword" aren't reported.
 * @param {string} name  Name of the setting or field
 * @param {*} value      Plain value
 * @param {number} [depth]
 * @param {boolean} [isInherited]  Does the name of a parent already match?
 * @returns {boolean}
 */
export function isSensitive(name, value, depth = 0, isInherited = false) {
  const isMatch = isInherited || SENSITIVE_NAME.test(toWords(name));
  if (typeof value === 'string') return isMatch && value.trim() !== '';
  if (!value || typeof value !== 'object' || depth > 8) return false;
  return Object.entries(value).some(([key, entry]) => isSensitive(key, entry, depth + 1, isMatch));
}
