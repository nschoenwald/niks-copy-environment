import Core from '../core.js';
import { MODULE_STATUS } from '../data-helper.js';
import Importer, { ImportError } from '../importer.js';
import SettingsAppBase from './base-app.js';

const { DialogV2 } = foundry.applications.api;
const { renderTemplate } = foundry.applications.handlebars;

export default class SettingsImportApp extends SettingsAppBase {
  #rawData;

  /** Users chosen for the players of the file, see {@link Importer.analyze}. */
  #playerMatches = new Map();

  constructor(rawData, options = {}) {
    super(options);
    this.#rawData = rawData;
    this.analysis = Importer.analyze(rawData);
  }

  static DEFAULT_OPTIONS = {
    id: 'niks-copy-environment-import',
    window: {
      title: 'niks-copy-environment.import.title',
      icon: 'fa-solid fa-file-import',
    },
    position: {
      width: 860,
      height: 720,
    },
    actions: {
      applyImport: SettingsImportApp.#onApplyImport,
    },
  };

  static PARTS = {
    form: {
      template: 'modules/niks-copy-environment/templates/import-dialog.hbs',
      scrollable: ['.app-body'],
    },
  };

  static PLAYER_CHECKBOX = '.player-field-checkbox';

  static SUMMARY_KEY = 'niks-copy-environment.import.summaryCount';

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const counts = {
      total: 0,
      changed: 0,
      active: 0,
      inactive: 0,
      missing: 0,
      system: 0,
    };

    for (const g of this.analysis.groups) {
      const n = g.settings.length;
      counts.total += n;
      counts.changed += g.settings.filter((s) => s.isChanged).length;
      if (g.type === MODULE_STATUS.ACTIVE) counts.active += n;
      else if (g.type === MODULE_STATUS.INACTIVE) counts.inactive += n;
      else if (g.type === MODULE_STATUS.MISSING) counts.missing += n;
      else if (g.type === MODULE_STATUS.CORE || g.type === MODULE_STATUS.SYSTEM) counts.system += n;
    }

    const users = game.users.map((u) => ({ id: u.id, name: u.name }));
    return Object.assign(context, {
      groups: this.analysis.groups,
      players: this.analysis.players.map((player) => ({
        ...player,
        users: users.map((u) => ({ ...u, isMatch: u.id === player.id })),
      })),
      hasPlayerChanges: this.analysis.players.some((p) => p.differences.length > 0),
      playerSearch: this.analysis.players
        .flatMap((p) => [p.sourceName, p.name, ...p.differences.map((d) => d.field)])
        .filter(Boolean)
        .join(' '),
      merge: this.analysis.merge,
      canMerge: this.analysis.canMerge,
      isGM: game.user.isGM,
      hasUnknownScopes: this.analysis.groups.some((g) => g.type !== MODULE_STATUS.MISSING
        && g.settings.some((s) => s.isChanged && s.scope === null)),
      counts,
    });
  }

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.addEventListener('change', (event) => {
      const { target } = event;
      if (target.matches('.player-match')) {
        const index = Number(target.dataset.index);
        // A user can only be matched once, so take it away from the player that had it
        for (const player of this.analysis.players) {
          if (target.value && player.id === target.value && player.index !== index) this.#playerMatches.set(player.index, null);
        }
        this.#playerMatches.set(index, target.value || null);
        this.#reanalyze({ merge: this.analysis.merge });
      } else if (target.matches('.merge-lists')) {
        this.#reanalyze({ merge: target.checked });
      }
    });
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    for (const id of this.#collapsedCards) {
      this._setCollapsed(this.element.querySelector(`.module-card[data-id="${CSS.escape(id)}"], .players-card[data-type="${CSS.escape(id)}"]`), true);
    }
  }

  /**
   * Ticked state by setting key or player change id. Kept across comparisons, because an entry can be unchanged, and
   * therefore disabled, in between.
   * @type {Map<string, boolean>}
   */
  #selection = new Map();

  /** Cards that were collapsed before the last re-render. */
  #collapsedCards = [];

  /**
   * Compare again with other options, keeping what the user has ticked and collapsed.
   * @param {{merge: boolean}} options
   */
  #reanalyze({ merge }) {
    for (const cb of this.element.querySelectorAll('.setting-checkbox:not(:disabled), .player-field-checkbox:not(:disabled)')) {
      this.#selection.set(cb.dataset.key ?? cb.dataset.id, cb.checked);
    }
    this.#collapsedCards = Array.from(this.element.querySelectorAll('.module-card, .players-card'))
      .filter((card) => card.querySelector('.collapsed'))
      .map((card) => card.dataset.id ?? card.dataset.type);

    this.analysis = Importer.analyze(this.#rawData, { merge, playerMatches: this.#playerMatches });
    const entries = [
      ...this.analysis.groups.flatMap((g) => g.settings),
      ...this.analysis.players.flatMap((p) => p.differences),
    ];
    for (const entry of entries) {
      if (!entry.isDisabled) entry.isSelected = this.#selection.get(entry.key ?? entry.id) ?? entry.isSelected;
    }
    this.render();
  }

  /** @override */
  _updateSelectionState() {
    super._updateSelectionState();

    // Warn if the module list differs and isn't imported
    const moduleConfigCb = this.element.querySelector('.setting-checkbox[data-key="core.moduleConfiguration"]');
    const moduleWarningEl = this.element.querySelector('.core-module-warning');
    if (moduleWarningEl && moduleConfigCb) {
      moduleWarningEl.classList.toggle('hidden', moduleConfigCb.checked || moduleConfigCb.disabled);
    }

    // Missing modules selected warning
    const missingWarningEl = this.element.querySelector('.missing-modules-warning');
    if (missingWarningEl) {
      missingWarningEl.classList.toggle('hidden', !this.element.querySelector(
        `.module-card[data-type="${MODULE_STATUS.MISSING}"] .setting-checkbox:checked`));
    }
  }

  /** Guards against starting a second import while one is running. */
  #isImporting = false;

  static async #onApplyImport(event, target) {
    if (this.#isImporting) return;
    this.#isImporting = true;
    target.disabled = true;
    try {
      await this.#import();
    } catch (e) {
      console.error('Copy Environment | Import error:', e);
      const message = e instanceof ImportError ? e.message : game.i18n.localize('niks-copy-environment.import.errorOccurred');
      ui.notifications.error(message, { permanent: true, console: false });
    } finally {
      this.#isImporting = false;
      target.disabled = false;
    }
  }

  async #import() {
    const keys = new Set(Array.from(
      this.element.querySelectorAll('.setting-checkbox:checked:not(:disabled)'), (cb) => cb.dataset.key));
    const playerChanges = new Set(Array.from(
      this.element.querySelectorAll('.player-field-checkbox:checked:not(:disabled)'), (cb) => cb.dataset.id));

    const plan = Importer.buildPlan(this.analysis, { keys, playerChanges });
    if (plan.isEmpty) {
      ui.notifications.warn(game.i18n.localize('niks-copy-environment.import.nothingSelected'));
      return;
    }

    const confirmation = await this.#confirm(plan);
    if (!confirmation) return;

    if (confirmation.backup) Core.download(Importer.buildBackup(plan), Core.getFilename('foundry-settings-backup'));

    // On failure the dialog stays open, so the selection can be corrected
    const { failedClientKeys } = await Importer.execute(plan);

    try {
      await Importer.rememberChoices(this.analysis, keys);
    } catch (e) {
      console.warn('Copy Environment | Could not remember the import choices:', e);
    }

    await this.close();
    if (failedClientKeys.length) {
      // Wait for the user, so the list can be read before the reload
      await DialogV2.prompt({
        modal: true,
        window: { title: 'niks-copy-environment.import.title' },
        content: await renderTemplate('modules/niks-copy-environment/templates/import-failed.hbs', { failedClientKeys }),
        ok: { label: 'niks-copy-environment.import.reloadNow', icon: 'fa-solid fa-rotate-right' },
      });
      this.#reload(plan);
    } else {
      ui.notifications.info(game.i18n.localize('niks-copy-environment.import.successReloading'), { permanent: true });
      window.setTimeout(() => this.#reload(plan), 4000);
    }
  }

  /**
   * Show what is going to happen and ask whether to continue.
   * @param {object} plan
   * @returns {Promise<{backup: boolean}|false|null>}
   */
  async #confirm(plan) {
    const summary = Object.entries(plan.counts)
      .filter(([, count]) => count > 0)
      .map(([type, count]) => game.i18n.format(`niks-copy-environment.import.plan.${type}`, { count }));
    const content = await renderTemplate('modules/niks-copy-environment/templates/import-confirm.hbs', {
      summary,
      missingCount: plan.missingCount,
      unknownScopeCount: plan.unknownScopeCount,
      reloadsOthers: plan.affectsOthers && game.users.some((u) => u.active && !u.isSelf),
    });

    return DialogV2.wait({
      modal: true,
      window: { title: 'niks-copy-environment.import.plan.title', icon: 'fa-solid fa-list-check' },
      position: { width: 480 },
      content,
      rejectClose: false,
      buttons: [
        {
          action: 'import',
          label: 'niks-copy-environment.import.plan.confirm',
          icon: 'fa-solid fa-file-import',
          default: true,
          callback: (_event, button) => ({ backup: button.form.elements.backup.checked }),
        },
        // Must be false: DialogV2 replaces null and undefined with the button's action, which is truthy
        { action: 'cancel', label: 'Cancel', icon: 'fa-solid fa-xmark', callback: () => false },
      ],
    });
  }

  /** Reload this client, and all other connected clients if world data changed. */
  #reload(plan) {
    if (plan.affectsOthers && game.user.can('SETTINGS_MODIFY')) game.socket.emit('reload');
    foundry.utils.debouncedReload();
  }
}
