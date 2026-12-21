// @description Notifies you when new plugins appear, keeping a record of the plugins you have already seen so each new one is flagged once.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway
/*
 * NewPluginsManager port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: NewPluginsManager by Sqaaakoi (Equicord, a Vencord fork). The
 * source carries no version of its own, so none is claimed here.
 *
 * What it does: keeps a record of the plugins you have already seen. When new
 * plugins show up it notifies you, so you can notice and enable them. This is
 * Equicord's NewPluginsManager ("Utility that notifies you when new plugins
 * are added"), ported.
 *
 * How it works: on every connection (the READY gateway event, Phoenix' closest
 * analogue of Vencord's POST_CONNECTION_OPEN flux event) and once on load, it
 * compares the plugins it can see against a stored record. The record uses the
 * original's own data keys, NewPluginsManager_KnownSettings and
 * NewPluginsManager_KnownPlugins (legacy), in phoenix.storage. Plugins it has
 * not seen before are reported with phoenix.ui.notify and listed on a page with
 * the original's two actions: "Don't show this again" and "Continue". Continuing
 * writes the current plugin set as known (writeKnownSettings merges current and
 * known, exactly as the original does) so the same plugins are not flagged
 * again. The modal is shown at most once per session, mirroring the original's
 * module-level hasSeen guard.
 *
 * Limitations (Phoenix has no plugin registry API, so this port is partial):
 * - The plugin list is derived from the registered slash commands
 *   (phoenix.commands.list()), the only enumeration the typed API offers. Each
 *   command names the plugin that owns it, but plugins that register no command
 *   are invisible, so new plugins can go unnoticed.
 * - Phoenix cannot read other plugins' settings schemas, so the original's
 *   per-plugin "new settings" detection has no source here. The known-settings
 *   record keeps the original's shape (plugin -> settings), but the settings
 *   sets stay empty.
 * - Phoenix has no API to toggle another plugin's enabled state, so the
 *   original's PluginCard grid (enable a new plugin from the modal) has no
 *   counterpart; enable plugins in Sunbird's own settings instead.
 * - "Don't show this again" flips a switch setting rather than the plugin's own
 *   enabled flag, because Phoenix exposes no way for a plugin to disable itself.
 * - The original's CSS grid styling and the Equicord sponsor Notice have no
 *   DOM to hang on; they are dropped rather than faked.
 */
(() => {
    "use strict";

    // The original plugin has no settings of its own (only its enabled flag);
    // this switch carries the original's "Don't show this again" behaviour.
    const settings = phoenix.settings.define({
        showNotifications: {
            type: "switch",
            title: "Show new plugin notifications",
            description: "Notify you when new plugins appear. This is the original's \"Don't show this again\" toggle.",
            default: true
        }
    });

    // Same data keys as the original plugin.
    const KNOWN_PLUGINS_LEGACY_DATA_KEY = "NewPluginsManager_KnownPlugins";
    const KNOWN_SETTINGS_DATA_KEY = "NewPluginsManager_KnownSettings";

    // The original shows the modal at most once per session.
    let hasSeen = false;

    function notify(text) {
        // Phoenix's notify reads body, not text.
        try {
            phoenix.ui.notify({ title: "New Plugins", body: text, durationMs: 0 });
        } catch (e) {
            try { phoenix.ui.toast(text); } catch (e2) { /* nothing else to fall back to */ }
        }
    }

    // Phoenix has no plugin registry. The only enumeration the typed API offers
    // is the list of registered slash commands, each of which names the plugin
    // that owns it. This is partial: plugins without commands are missed.
    function getCurrentPlugins() {
        const names = new Set();
        try {
            const commands = phoenix.commands.list();
            if (Array.isArray(commands)) {
                for (const command of commands) {
                    if (command && typeof command.plugin === "string" && command.plugin) {
                        names.add(command.plugin);
                    }
                }
            }
        } catch (e) { /* commands unavailable: treat as no plugins seen */ }
        return Array.from(names);
    }

    // Phoenix cannot read other plugins' settings schemas, so every plugin's
    // settings set is empty. The map keeps the original's shape regardless.
    function getCurrentSettings(pluginNames) {
        const map = new Map();
        for (const name of pluginNames) map.set(name, new Set());
        return map;
    }

    function readKnownSettings() {
        const raw = phoenix.storage.get(KNOWN_SETTINGS_DATA_KEY);
        const map = new Map();
        if (raw && typeof raw === "object") {
            if (Array.isArray(raw)) {
                for (const entry of raw) {
                    if (Array.isArray(entry) && typeof entry[0] === "string") {
                        map.set(entry[0], new Set(Array.isArray(entry[1]) ? entry[1] : []));
                    }
                }
            } else {
                for (const [plugin, list] of Object.entries(raw)) {
                    if (typeof plugin === "string") {
                        map.set(plugin, new Set(Array.isArray(list) ? list : []));
                    }
                }
            }
        }
        return map;
    }

    function writeMap(map) {
        // Stored as [plugin, settings[]] pairs so it survives JSON round-trips.
        const pairs = Array.from(map).map(([plugin, set]) => [plugin, Array.from(set)]);
        try { phoenix.storage.set(KNOWN_SETTINGS_DATA_KEY, pairs); } catch (e) { /* disk write failed */ }
    }

    function getKnownSettings() {
        let map = readKnownSettings();
        if (map.size === 0) {
            // First run: seed from the legacy known-plugins list plus the
            // plugins we can see, exactly as the original does.
            const legacy = phoenix.storage.get(KNOWN_PLUGINS_LEGACY_DATA_KEY);
            const legacyNames = Array.isArray(legacy) ? legacy.filter(name => typeof name === "string") : [];
            const names = Array.from(new Set([...getCurrentPlugins(), ...legacyNames]));
            map = getCurrentSettings(names);
            writeMap(map);
        }
        return map;
    }

    function getNewPlugins() {
        const known = getKnownSettings();
        return getCurrentPlugins().filter(name => !known.has(name));
    }

    // Mirror of the original writeKnownSettings: merge the current plugins and
    // the known ones, then persist.
    function writeKnownSettings() {
        const current = getCurrentSettings(getCurrentPlugins());
        const known = readKnownSettings();
        const merged = new Map();
        const names = new Set([...current.keys(), ...known.keys()]);
        for (const name of names) {
            merged.set(name, new Set([
                ...(current.get(name) || []),
                ...(known.get(name) || [])
            ]));
        }
        writeMap(merged);
    }

    // The original's modal, rebuilt as a page because Phoenix has no modal API.
    // Phoenix has no way to enable a plugin from here, so the list is read-only;
    // "Continue" only records the current set as known, like the original.
    function openDetails(newPlugins) {
        const lines = newPlugins.join("\n");
        if (phoenix.ui.openPage) {
            const handle = phoenix.ui.openPage({
                title: `New Plugins and Settings (${newPlugins.length})`,
                sections: [
                    {
                        type: "notice",
                        title: "New plugins have been added since your last visit.",
                        text: "Enable any you would like in Sunbird's settings, then continue."
                    },
                    { type: "text", title: "New plugins", text: lines },
                    {
                        type: "buttons",
                        buttons: [
                            {
                                label: "Don't show this again",
                                onPress() {
                                    settings.showNotifications = false;
                                    handle.close();
                                }
                            },
                            {
                                label: "Continue",
                                primary: true,
                                onPress() {
                                    writeKnownSettings();
                                    handle.close();
                                }
                            }
                        ]
                    }
                ]
            });
        } else {
            // No page support: record the set as known and move on.
            writeKnownSettings();
        }
    }

    async function check() {
        try {
            if (hasSeen) return;
            if (!settings.showNotifications) return;
            const newPlugins = getNewPlugins();
            // Phoenix cannot enumerate settings schemas, so there are no new
            // settings to report here; the original would also flag plugins that
            // gained settings. See the header's Limitations.
            if (!newPlugins.length) return;
            hasSeen = true;
            notify(newPlugins.length === 1
                ? `1 new plugin: ${newPlugins[0]}`
                : `${newPlugins.length} new plugins: ${newPlugins.join(", ")}`);
            openDetails(newPlugins);
        } catch (e) {
            try { phoenix.log.error("NewPluginsManager check failed:", String((e && e.message) || e)); } catch (e2) { /* log unavailable */ }
        }
    }

    // Phoenix' closest analogue of POST_CONNECTION_OPEN. Some builds deliver
    // READY outside the gateway registry, so the sig may be missing; the load
    // check below covers that.
    const readySig = phoenix.gateway && phoenix.gateway.ready;
    if (readySig) {
        phoenix.on(readySig, () => { void check(); });
    }

    // Check on load and once more after a short delay, in case this plugin loads
    // before the others register their commands, or READY already fired.
    void check();
    phoenix.sleep(2500).then(() => { if (!hasSeen) void check(); });

    phoenix.onUnload(() => {
        // The gateway hook and the settings go away with the plugin; nothing
        // else was started that needs undoing.
    });
})();