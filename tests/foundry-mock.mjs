/* global process */
/**
 * A small stand-in for the parts of Foundry that the import and export logic uses.
 * The utility functions and constants are Foundry's own, read from a local installation:
 * FOUNDRY_PATH, or the newest FoundryVTT-Node-14.* folder next to this repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function findFoundry() {
  if (process.env.FOUNDRY_PATH) return process.env.FOUNDRY_PATH;
  const parent = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const name = fs.readdirSync(parent)
    .filter((n) => n.startsWith('FoundryVTT-Node-14.'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .pop();
  if (!name) throw new Error('No Foundry V14 found. Set FOUNDRY_PATH to a Foundry installation folder.');
  return path.join(parent, name);
}

const load = (file) => import(pathToFileURL(path.join(findFoundry(), file)));
globalThis.window = globalThis;
globalThis.CONST = await load('common/constants.mjs');
await load('common/primitives/_module.mjs');
const helpers = await load('common/utils/helpers.mjs');

export const MODULE = 'niks-copy-environment';

/** Create a fresh world. Returns the handles that tests use to set it up and to look at the result. */
export function createWorld({ role = 4, dispatch } = {}) {
  const requests = [];
  const local = new Map();
  const docs = [];
  const users = [];
  const folders = [];
  const modules = new Map();
  const registered = new Map();

  const world = {
    [Symbol.iterator]: () => docs[Symbol.iterator](),
    getSetting: (key, user = null) => docs.find((d) => d.key === key && d.user === user),
  };
  const client = {
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => {
      if (typeof value !== 'string') throw new Error('Tests expect serialized values');
      local.set(key, value);
    },
  };

  const addUser = (data) => {
    const user = {
      id: `user-${data.name}`, role: 1, avatar: null, color: null, permissions: {}, flags: {}, isValid: true,
      canUserModify: (by) => by.role >= 3 || by.id === user.id,
      validate: () => { if (!user.isValid) throw new Error('invalid'); },
      ...data,
    };
    user._source = { avatar: user.avatar };
    users.push(user);
    return user;
  };
  const self = addUser({
    name: 'Me', role, isSelf: true, isGM: role >= 3, hasRole: (r) => role >= globalThis.CONST.USER_ROLES[r],
  });

  class Setting {
    constructor(data) {
      Object.assign(this, data);
      const cast = registered.get(data.key)?.cast;
      if (cast) this.value = cast(data.value);
    }
    canUserModify(user) { return user.isGM && this.key !== 'core.permissions'; }
  }

  const register = (id, config) => {
    const [namespace, ...key] = id.split('.');
    registered.set(id, { namespace, key: key.join('.'), default: null, ...config });
  };

  globalThis.foundry = {
    utils: { ...helpers, Color: { from: (c) => ({ css: String(c) }) } },
    documents: { Setting: { implementation: Setting } },
    helpers: {
      SocketInterface: {
        dispatch: async (event, data) => {
          requests.push(...data);
          return dispatch?.(data) ?? { results: data.map((r) => ({ ...r, result: [] })) };
        },
      },
    },
  };
  const findFolder = (id) => folders.find((f) => f._id === id);
  globalThis.game = {
    version: '14.371',
    system: { id: 'dnd5e', version: '6.1.2', title: 'D&D', authors: [] },
    world: { id: 'target-world' },
    user: self,
    users: Object.assign(users, { getName: (n) => users.find((u) => u.name === n), get: (id) => users.find((u) => u.id === id) }),
    folders: { get: findFolder, filter: (fn) => folders.filter(fn) },
    modules: { get: (id) => modules.get(id), map: (fn) => Array.from(modules.values()).map(fn) },
    i18n: { localize: (k) => k, format: (k, data) => `${k} ${JSON.stringify(data)}` },
    settings: {
      settings: registered,
      storage: new Map([['world', world], ['user', world], ['client', client]]),
      get: (namespace, key) => {
        const id = `${namespace}.${key}`;
        const config = registered.get(id);
        if (!config) throw new Error(`${id} is not registered`);
        if (config.scope === 'client') return local.has(id) ? JSON.parse(local.get(id)) : config.default;
        const doc = world.getSetting(id, config.scope === 'user' ? self.id : null);
        return doc ? doc.value : config.default;
      },
      set: async (namespace, key, value) => local.set(`${namespace}.${key}`, JSON.stringify(value)),
    },
  };

  register(`${MODULE}.import-choices`, { scope: 'client', default: {} });
  register(`${MODULE}.diff-length`, { scope: 'world', default: 500 });

  return {
    requests, local, docs, folders, self, addUser, register,
    addModule: (id, active = true, flags = {}) => modules.set(id, { id, title: id, version: '1.0.0', active, authors: [], flags }),
    addDoc: (key, value, user = null) => docs.push({ _id: `doc-${docs.length}`, key, value, user }),
    addFolder: (data) => folders.push({ type: 'Compendium', toObject: () => data, ...data }),
  };
}
