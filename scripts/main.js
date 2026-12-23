/*!
 * The New Unknown (Daggerheart)
 * 2026 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */
/**
 * The New Unknown (Daggerheart) — module entry point.
 *
 * Wiring overview:
 * - `init`  — register the run-once preset setting, then inject TNU domains and
 *             weapon/armor features into `CONFIG.DH`. This MUST happen in `init`,
 *             before `Game.initializeDocuments()` validates world items: the
 *             `domainCard` `domain` field validates against `allDomains()`, so a
 *             stored TNU domain (e.g. "terra") would otherwise be rejected and
 *             abort world setup. (`CONFIG.DH` is assigned at the system's module
 *             top level, so it already exists when `init` fires.) The ship
 *             document sub-types register their data models and sheets here too.
 * - `setup` — append TNU conditions to `CONFIG.statusEffects` and give the ship
 *             its token bar attributes. This MUST happen in `setup`, after the
 *             system's own `setup` hook rebuilds `CONFIG.statusEffects` and
 *             `CONFIG.Actor.trackableAttributes` from scratch; the module's
 *             callback runs after the system's because the module ESM loads
 *             after the system ESM.
 * - `ready` — apply the GM-only, run-once currency preset, and hide the SRD
 *             from the Compendium Browser (also run-once).
 * - `i18nInit` — relabel the Spellcast strings of Daggerheart: Nice Sheets.
 * - `renderChatMessageHTML` — wire the module buttons of a ship's Stress
 *             overflow card.
 * - `daggerheart.postCalculateDamage` — offer a ship's Armor Slot against a hit,
 *             and hold back a Stress past its last slot, which deactivates a
 *             module instead of marking a Hit Point.
 *
 * The i18n relabels (Trauma, Power Trait, Kinetic/Energy) are applied
 * automatically by Foundry from `lang/en.json`, which loads after — and so
 * overrides — the system's language file.
 *
 * @module main
 */

import {
  MODULE_ID,
  SYSTEM_ID,
  PRESET_VERSION_KEY,
  SRD_HIDDEN_KEY,
  SHIP_TYPE,
  SHIP_MODULE_TYPE,
  SHIP_CARD_TYPE,
  IMPLANT_CATEGORY,
  TNU_SOURCES
} from "./constants.js";
import { TNU_DOMAINS, TNU_CARD_TYPES } from "./domains.js";
import { TNU_WEAPON_FEATURES, TNU_ARMOR_FEATURES } from "./features.js";
import { TNU_CONDITIONS } from "./conditions.js";
import { applyCurrencyPreset } from "./homebrew.js";
import { hideSrdFromBrowser } from "./compendium-browser.js";
import { ShipModel } from "./ship/ship-model.js";
import { ShipModuleModel } from "./ship/ship-module-model.js";
import { ShipCardModel } from "./ship/ship-card-model.js";
import { ShipSheet, SHIP_ACTIONS_PARTIAL } from "./ship/ship-sheet.js";
import { ShipModuleSheet, ShipCardSheet } from "./ship/ship-item-sheets.js";
import { bindStressOverflowCard } from "./ship/ship-actions.js";
import { onShipCalculatedDamage } from "./ship/ship-damage.js";

/**
 * Register the module-scoped world settings that keep the currency write and
 * the SRD browser exclusion run-once.
 *
 * Called from the `init` hook.
 * @returns {void}
 */
function registerSettings() {
  game.settings.register(MODULE_ID, PRESET_VERSION_KEY, {
    name: "TNU homebrew preset version",
    scope: "world",
    config: false,
    type: Number,
    default: 0
  });
  game.settings.register(MODULE_ID, SRD_HIDDEN_KEY, {
    name: "TNU SRD hidden from the Compendium Browser",
    scope: "world",
    config: false,
    type: Boolean,
    default: false
  });
}

/**
 * Merge TNU domains and weapon/armor features into the live system config.
 * Runs in `init` (see module-level note) so stored items that reference them
 * pass validation during document initialization.
 *
 * - Domains → the plain `CONFIG.DH.DOMAIN.domains` object that `allDomains()`
 *   reads live (and that the `domainCard` field validates against).
 * - Card types → the plain `CONFIG.DH.DOMAIN.cardTypes` object, which is the
 *   `choices` of the `domainCard` type field.
 * - Features → the plain `CONFIG.DH.ITEM.weaponFeatures` / `armorFeatures`
 *   objects that `allWeaponFeatures()` / `allArmorFeatures()` read live
 *   (see `injectFeatures`).
 *
 * @returns {void}
 */
function injectDomainsAndFeatures() {
  Object.assign(CONFIG.DH.DOMAIN.domains, TNU_DOMAINS);
  Object.assign(CONFIG.DH.DOMAIN.cardTypes, TNU_CARD_TYPES);
  injectFeatures(CONFIG.DH.ITEM.weaponFeatures, TNU_WEAPON_FEATURES);
  injectFeatures(CONFIG.DH.ITEM.armorFeatures, TNU_ARMOR_FEATURES);
  // Loot categories (Daggerheart 2.12): `sheetGroup` gives the implants their own inventory
  // section, and the Compendium Browser's loot tab filters on the registered keys.
  CONFIG.DH.ITEM.itemCategories[IMPLANT_CATEGORY] = { label: "Implant", sheetGroup: "Implants" };
  // Source groups (Daggerheart 2.13): the browser's source filter and the attribution
  // dialog read them at render time; unlisted sources fall under "Other". The system
  // shows group labels as given, without localizing them.
  CONFIG.DH.GENERAL.attributionSources[MODULE_ID] = {
    label: "The New Unknown",
    values: TNU_SOURCES.map(label => ({ label }))
  };
}

/**
 * Write TNU keywords into a system feature dictionary. A keyword with `reuse`
 * borrows the base feature's `actions`/`effects`/`rollModifiers`, renamed to the TNU keyword so
 * a Precise weapon doesn't show a "Reliable" effect. The base entries are
 * captured first because some TNU keys overwrite base keys.
 *
 * @param {Record<string, object>} target - `weaponFeatures` or `armorFeatures`
 * @param {Record<string, object>} features - the TNU keywords
 * @returns {void}
 */
function injectFeatures(target, features) {
  const base = { ...target };
  const rename = (list, { label, description }) => list?.map(entry => ({ ...entry, name: label, description }));
  for (const [key, { reuse, ...feature }] of Object.entries(features)) {
    const source = reuse ? base[reuse] : null;
    if (reuse && !source) console.warn(`${MODULE_ID} | base feature "${reuse}" not found for "${key}"`);
    target[key] = source
      ? {
        ...feature,
        actions: rename(source.actions, feature),
        effects: rename(source.effects, feature),
        rollModifiers: source.rollModifiers
      }
      : feature;
  }
}

/**
 * Append the TNU conditions to `CONFIG.statusEffects` so they appear in the
 * token HUD status menu. Runs in `setup`, after the system's `setup` hook has
 * rebuilt the array.
 *
 * @returns {void}
 */
function injectConditions() {
  CONFIG.statusEffects.push(...TNU_CONDITIONS);
}

/**
 * Register the data models of the module's document sub-types (declared under
 * `documentTypes` in module.json). Runs in `init`, before world documents are
 * initialized.
 *
 * @returns {void}
 */
function registerShipModels() {
  Object.assign(CONFIG.Actor.dataModels, { [SHIP_TYPE]: ShipModel });
  Object.assign(CONFIG.Item.dataModels, { [SHIP_MODULE_TYPE]: ShipModuleModel, [SHIP_CARD_TYPE]: ShipCardModel });
}

/**
 * Register the ship and ship item sheets. The system unregisters the core
 * actor and item sheets and registers its own for its types only, so the
 * module's types have no sheet without these.
 *
 * @returns {void}
 */
function registerShipSheets() {
  // The feature list is one partial shared by the Modules and Cards tabs.
  foundry.applications.handlebars.loadTemplates({
    [SHIP_ACTIONS_PARTIAL]: `modules/${MODULE_ID}/templates/ship/actions.hbs`
  });
  const { DocumentSheetConfig } = foundry.applications.apps;
  // `themes: null`: the sheets are always dark, so the sheet configuration
  // offers no theme for them.
  DocumentSheetConfig.registerSheet(foundry.documents.Actor, MODULE_ID, ShipSheet,
    { types: [SHIP_TYPE], themes: null, makeDefault: true, label: "TNU Ship" });
  DocumentSheetConfig.registerSheet(foundry.documents.Item, MODULE_ID, ShipModuleSheet,
    { types: [SHIP_MODULE_TYPE], themes: null, makeDefault: true, label: "TNU Ship Module" });
  DocumentSheetConfig.registerSheet(foundry.documents.Item, MODULE_ID, ShipCardSheet,
    { types: [SHIP_CARD_TYPE], themes: null, makeDefault: true, label: "TNU Ship Card" });
}

/**
 * Give ship tokens their bar and value attributes. Without an entry, core
 * offers the union of every actor type's attributes.
 *
 * @returns {void}
 */
function registerShipTrackables() {
  CONFIG.Actor.trackableAttributes[SHIP_TYPE] = {
    bar: ["resources.hitPoints", "resources.stress", "resources.hope", "resources.armor"],
    value: ["evasion", "proficiency", "damageThresholds.major", "damageThresholds.severe"]
  };
}

/**
 * Relabel the Spellcast strings of Daggerheart: Nice Sheets, which keeps its
 * own keys instead of the system's relabelled ones. A `lang/en.json` entry
 * would lose: Foundry merges language files in module order, and
 * `dh-nice-sheets` sorts after `daggerheart-tnu`. So the strings are written
 * over the merged translations once they are loaded.
 *
 * Called from the `i18nInit` hook.
 * @returns {void}
 */
function relabelNiceSheets() {
  if (!game.modules.get("dh-nice-sheets")?.active) return;
  foundry.utils.mergeObject(game.i18n.translations, {
    DH_NICE_SHEETS: {
      Spellcast: "Power",
      Companion: { rollHint: "{name}'s Power · {trait}" }
    }
  });
}

Hooks.once("i18nInit", relabelNiceSheets);
Hooks.once("init", () => {
  registerSettings();
  injectDomainsAndFeatures();
  registerShipModels();
  registerShipSheets();
});
Hooks.once("setup", () => {
  injectConditions();
  registerShipTrackables();
});
Hooks.once("ready", () => {
  applyCurrencyPreset();
  hideSrdFromBrowser();
});
Hooks.on("renderChatMessageHTML", bindStressOverflowCard);
Hooks.on(`${SYSTEM_ID}.postCalculateDamage`, onShipCalculatedDamage);
