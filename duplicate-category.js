// @description Adds a Duplicate Category option to the category context menu: name the copy and optionally copy the original category's permissions into it.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord gateway
/*
 * DuplicateCategory port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: DuplicateCategory by lethied (EquicordDevs); the source lists no version.
 *
 * What it does: right-click a category and press "Duplicate Category" to create a
 * copy of it. A page asks for the new category's name (prefilled with the original
 * name, capped at 100 characters like the old input's maxLength) and whether to
 * copy the original category's permission overwrites or start from the server's
 * defaults, then creates the category through Discord's API.
 *
 * How it works: one channel-menu row (phoenix.ui.addMenuAction, target "channel")
 * covers both of the original's menu patches (channel-context and
 * channel-category-context). It is shown only when the right-clicked channel is a
 * guild category (type 4) and the user holds Manage Channels, checked against a
 * cache of channels and per-guild permissions seeded from phoenix.stores, READY
 * and gateway events so the gate answers synchronously, the way the old plugin
 * read ChannelStore and PermissionStore. The press re-reads the category over
 * REST, re-checks the permission, opens the page, and Create POSTs
 * /guilds/{guild}/channels with the same name, type 4 and the mapped permission
 * overwrites (or an empty list when copying is off), then toasts "Category
 * created." Errors keep the page open so the press can be retried.
 *
 * Limitations:
 * - The original's centered Modal becomes a full-screen page (phoenix.ui.openPage).
 *   There is no inline notice strip, so failures surface as notifications instead,
 *   and the Create button has no loading/disabled state; an empty name bails with
 *   a notice and a saving guard stops double presses.
 * - The menu gate reads cached data: a category missing from the cache (before the
 *   store seed finishes) stays hidden, and the Copy Permissions switch may not
 *   visibly update if the runtime cannot redraw the page — the press still reads
 *   the live state either way.
 * - Permission checks use cached guild permission bits where Discord reports them
 *   and fall back to reading the member over REST; if neither is available the
 *   press reports a missing permission instead of silently allowing.
 * - The success toast carries no variant (Phoenix toasts have none).
 * - styles.css (the switch, label and toggle styling) has no DOM counterpart.
 */
(() => {
    "use strict";

    const GUILD_CATEGORY = 4;
    const MAX_NAME_LENGTH = 100;

    // MANAGE_CHANNELS (bit 4) and ADMINISTRATOR (bit 3), the old plugin's
    // PermissionsBits.MANAGE_CHANNELS check. Discord serializes permissions as a
    // variable-length integer string, so bits are read, not names.
    const MANAGE_CHANNELS_BIT = BigInt(1) << BigInt(4);
    const ADMINISTRATOR_BIT = BigInt(1) << BigInt(3);

    function toast(text) {
        phoenix.ui.toast(text);
    }

    // Phoenix's notify reads body, not text, and has no success variant.
    function notify(text, danger) {
        phoenix.ui.notify({
            title: "Duplicate Category",
            body: text,
            accent: danger ? 0xFFFF0000 : undefined
        });
    }

    function canManageChannels(perms) {
        if (perms === undefined || perms === null) return false;
        if (Array.isArray(perms)) {
            return perms.some(p => p === "MANAGE_CHANNELS" || p === "ADMINISTRATOR");
        }
        try {
            const value = BigInt(perms);
            return (value & MANAGE_CHANNELS_BIT) !== BigInt(0) || (value & ADMINISTRATOR_BIT) !== BigInt(0);
        } catch (_) {
            return false;
        }
    }

    // ---- caches ----
    // channelId -> channel, so the menu gate can answer synchronously the way the
    // old plugin read ChannelStore. guildId -> the user's permission bits there.
    const channels = new Map();
    const guildPerms = new Map();

    function cacheChannel(channel) {
        if (!channel || typeof channel !== "object") return;
        if (typeof channel.id !== "string" || typeof channel.type !== "number") return;
        channels.set(channel.id, channel);
    }

    function cacheGuild(guild) {
        if (!guild || typeof guild !== "object") return;
        if (typeof guild.id === "string" && typeof guild.permissions === "string") {
            guildPerms.set(guild.id, guild.permissions);
        }
        if (Array.isArray(guild.channels)) {
            for (const channel of guild.channels) cacheChannel(channel);
        }
    }

    // Payloads may carry the channel directly, wrapped in `channel`, or as a
    // `channels` list (guilds and messages both do this).
    function extractChannels(payload) {
        if (!payload || typeof payload !== "object") return null;
        if (payload.channel && typeof payload.channel === "object") return [payload.channel];
        if (Array.isArray(payload.channels)) return payload.channels;
        if (typeof payload.id === "string" && typeof payload.type === "number") return [payload];
        return null;
    }

    // ---- keep the cache fresh ----
    for (const event of ["ready", "guildCreate", "guildUpdate", "channelCreate", "channelUpdate"]) {
        try {
            const sig = phoenix.gateway[event];
            if (!sig) continue;
            phoenix.on(sig, payload => {
                try {
                    if (!payload || typeof payload !== "object") return;
                    if (Array.isArray(payload.guilds)) {
                        for (const guild of payload.guilds) cacheGuild(guild);
                    }
                    cacheGuild(payload);
                    const list = extractChannels(payload);
                    if (list) {
                        for (const channel of list) cacheChannel(channel);
                    }
                } catch (_) { /* a bad payload must never crash the runtime */ }
            });
        } catch (_) { /* event missing on this build */ }
    }
    try {
        const sig = phoenix.gateway["channelDelete"];
        if (sig) {
            phoenix.on(sig, payload => {
                try {
                    if (payload && typeof payload.id === "string") channels.delete(payload.id);
                } catch (_) { /* ignore */ }
            });
        }
    } catch (_) { /* event missing on this build */ }

    // ---- seed the cache ----
    (async () => {
        // The channels table holds cached channels as JSON blobs (k TEXT, v BLOB);
        // CAST(v AS TEXT) yields the JSON string.
        try {
            const rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM channels");
            if (Array.isArray(rows)) {
                for (const row of rows) {
                    try {
                        cacheChannel(JSON.parse(row.v));
                    } catch (_) { continue; }
                }
            }
        } catch (_) { /* the store may not hold channels on this build */ }
        try {
            const res = await phoenix.discord.get("/users/@me/guilds");
            if (res.ok) {
                const guilds = await res.json();
                if (Array.isArray(guilds)) {
                    for (const guild of guilds) cacheGuild(guild);
                }
            }
        } catch (_) { /* ignore */ }
    })();

    // ---- menu gate ----
    function visible(ctx) {
        try {
            if (!ctx || ctx.target !== "channel") return false;
            const id = ctx.channelId || ctx.id;
            if (typeof id !== "string") return false;
            const channel = channels.get(id);
            if (!channel || channel.type !== GUILD_CATEGORY) return false;
            const guildId = channel.guild_id || ctx.guildId;
            if (typeof guildId !== "string") return false;
            const perms = guildPerms.get(guildId);
            // Unknown permission bits: show the row, and let the press re-check.
            if (perms === undefined) return true;
            return canManageChannels(perms);
        } catch (_) {
            return false;
        }
    }

    async function userCanManage(guildId) {
        const cached = guildPerms.get(guildId);
        if (cached !== undefined) return canManageChannels(cached);
        try {
            const res = await phoenix.discord.get(`/guilds/${guildId}/members/@me`);
            if (!res.ok) return false;
            const member = await res.json();
            return canManageChannels(member && member.permissions);
        } catch (_) {
            return false;
        }
    }

    // The old plugin re-read the category at create time and refused when it was
    // gone or no longer a category; keep that check.
    async function readCategory(categoryId) {
        const res = await phoenix.discord.get(`/channels/${categoryId}`);
        if (!res.ok) throw new Error(`Discord API ${res.status}`);
        const channel = await res.json();
        if (!channel || channel.type !== GUILD_CATEGORY) {
            throw new Error("The original category no longer exists.");
        }
        return channel;
    }

    // Same overwrite mapping as the old plugin: id and type pass through, allow
    // and deny are stringified. Overwrites may arrive as a list or a keyed object.
    function mapOverwrites(overwrites) {
        const list = Array.isArray(overwrites)
            ? overwrites
            : (overwrites && typeof overwrites === "object" ? Object.values(overwrites) : []);
        return list
            .filter(o => o && typeof o === "object" && o.id !== undefined && o.id !== null)
            .map(o => ({
                id: String(o.id),
                type: typeof o.type === "number" ? o.type : 0,
                allow: String(o.allow === undefined || o.allow === null ? 0 : o.allow),
                deny: String(o.deny === undefined || o.deny === null ? 0 : o.deny)
            }));
    }

    // ---- the modal's replacement: a page ----
    function openModal(channel) {
        let name = typeof channel.name === "string" ? channel.name : "";
        if (name.length > MAX_NAME_LENGTH) name = name.slice(0, MAX_NAME_LENGTH);
        let copyPermissions = true;
        let saving = false;
        let handle = null;

        function sections() {
            return [
                {
                    type: "field",
                    title: "Category Name",
                    description: "The name of the new category.",
                    value: name,
                    onInput(text) {
                        name = String(text || "").slice(0, MAX_NAME_LENGTH);
                    }
                },
                {
                    type: "switch",
                    title: "Copy Permissions",
                    description: "Copy the original category's permissions to the new category. Turn this off to use the server's default permissions.",
                    value: copyPermissions,
                    onToggle(on) {
                        copyPermissions = !!on;
                        redraw();
                    }
                },
                {
                    type: "buttons",
                    buttons: [
                        {
                            label: "Cancel",
                            onPress() {
                                if (handle) handle.close();
                            }
                        },
                        {
                            label: "Create Category",
                            primary: true,
                            onPress() {
                                void submit();
                            }
                        }
                    ]
                }
            ];
        }

        // Best-effort redraw after a toggle; a runtime that cannot update a
        // sections page keeps the old picture but the live state stays correct.
        function redraw() {
            if (!handle || !handle.update) return;
            try {
                handle.update({ sections: sections() });
            } catch (_) { /* ignore */ }
        }

        async function submit() {
            if (saving) return;
            const trimmed = name.trim();
            if (!trimmed) {
                notify("Enter a name for the new category.", true);
                return;
            }
            saving = true;
            try {
                // Re-read the category, the way the old createCategory did.
                const source = await readCategory(channel.id);
                const guildId = source.guild_id || channel.guild_id;
                if (typeof guildId !== "string") {
                    throw new Error("Could not find the server for this category.");
                }
                const res = await phoenix.discord.post(`/guilds/${guildId}/channels`, {
                    name: trimmed,
                    type: GUILD_CATEGORY,
                    permission_overwrites: copyPermissions ? mapOverwrites(source.permission_overwrites) : []
                });
                if (!res.ok) {
                    let detail = "";
                    try { detail = await res.text(); } catch (_) { /* ignore */ }
                    throw new Error(`Could not create the category (Discord API ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}). Check your permissions and try again.`);
                }
                if (handle) handle.close();
                toast("Category created.");
            } catch (err) {
                // The page stays open, like the old modal's error notice, so the
                // user can fix the name and retry.
                notify((err && err.message) || "Could not create the category. Check your permissions and try again.", true);
            } finally {
                saving = false;
            }
        }

        handle = phoenix.ui.openPage({
            title: "Create Category",
            sections: sections()
        });
    }

    async function onPress(ctx) {
        try {
            const id = ctx && (ctx.channelId || ctx.id);
            if (typeof id !== "string") {
                notify("Could not read the category.", true);
                return;
            }
            let channel = channels.get(id) || null;
            if (!channel) {
                try {
                    const res = await phoenix.discord.get(`/channels/${id}`);
                    if (res.ok) channel = await res.json();
                } catch (_) { /* ignore */ }
            }
            if (!channel || channel.type !== GUILD_CATEGORY) {
                notify("That channel is not a category.", true);
                return;
            }
            const guildId = channel.guild_id || (ctx && ctx.guildId);
            if (typeof guildId !== "string") {
                notify("Could not find the server for this category.", true);
                return;
            }
            if (!(await userCanManage(guildId))) {
                notify("You need the Manage Channels permission to duplicate a category.", true);
                return;
            }
            openModal(channel);
        } catch (err) {
            notify((err && err.message) || "Could not duplicate the category.", true);
        }
    }

    // ---- register ----
    const removers = [];
    try {
        if (phoenix.ui && phoenix.ui.addMenuAction) {
            const remover = phoenix.ui.addMenuAction({
                target: "channel",
                label: "Duplicate Category",
                visible,
                onPress(ctx) {
                    void onPress(ctx);
                }
            });
            if (remover) removers.push(remover);
        }
    } catch (_) { /* addMenuAction missing on this runtime */ }

    phoenix.onUnload(() => {
        for (const remover of removers) {
            try { remover(); } catch (_) { /* ignore */ }
        }
        channels.clear();
        guildPerms.clear();
    });
})();