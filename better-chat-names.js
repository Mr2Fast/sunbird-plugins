// @description Renames channel names everywhere they appear: capitalise words, drop dashes and underscores, remove emojis, plus custom capitalisation overrides.
// @version 3.1.0
// @author Break-Ben (ported to Sunbird)
// @permissions discord gateway
/*
 * Port of BetterChatNames for Sunbird (Phoenix).
 *
 * Credits: ported by Mr2Fast and Qwen4.
 * Ported from BetterChatNames v1.9.3 by Break-Ben (original).
 *
 * Sunbird renders the channel list from its read-only cache, and the channel
 * list does not reliably flow through the gateway/REST hooks, so this build:
 *   1. rewrites channel names in every gateway event and REST response it sees,
 *   2. reads the cached channels from the store and re-feeds renamed
 *      channelUpdate events back into the client so it re-renders,
 *   3. records a full diagnostic trail so the rename route can be verified
 *      against the real runtime.
 */
(() => {
    const settings = phoenix.settings.define({
        capitalise: {
            type: "switch",
            title: "Capitalise Words",
            description: "Capitalise the first letter of every word in channel names.",
            default: true
        },
        removeDashes: {
            type: "switch",
            title: "Remove Dashes and Underscores",
            description: "Replace dashes and underscores with spaces.",
            default: true
        },
        removeEmojis: {
            type: "switch",
            title: "Remove Emojis",
            description: "Strip emojis from channel names.",
            default: false
        },
        patchUnrestricted: {
            type: "switch",
            title: "Patch Unrestricted Channels",
            description: "Rename channels that can already contain capitals and spaces, such as voice channels and threads.",
            default: true
        },
        capitalOverrides: {
            type: "text",
            title: "Capitalisation Overrides",
            description: "A comma-separated list of words with custom capitalisations, for example \"and, FAQ, GitHub\". Only used when Capitalise Words is on; clear it to disable.",
            default: "and, or, of, the, for, to, at, a, FAQ, GitHub"
        }
    });

    // Channel types that already allow capitals and spaces (voice, threads, stage).
    const UNRESTRICTED_TYPES = new Set([2, 11, 12, 13]);
    const CATEGORY_TYPE = 4;

    const emojiRegex = /([-_]?\p{Extended_Pictographic}[-_┃]?)|(\uFE0F\u20E3)/gu;
    const dashRegex = /-|_/g;
    const letterRegex = /\p{L}+/gu;
    const wordRegex = /\b\p{L}+\b/gu;

    let overrideSource = null;
    let overrideMap = new Map();

    function getOverrides() {
        const source = settings.capitalOverrides || "";
        if (source !== overrideSource) {
            overrideSource = source;
            overrideMap = new Map(
                source.split(",").map(word => word.trim()).filter(Boolean).map(word => [word.toLowerCase(), word])
            );
        }
        return overrideMap;
    }

    // Same text rules as the old plugin.
    function patchText(text) {
        if (typeof text !== "string" || !text) return text;

        if (settings.removeEmojis) text = text.replace(emojiRegex, "");
        if (settings.removeDashes) text = text.replace(dashRegex, " ");

        if (settings.capitalise) {
            text = text.replace(letterRegex, word => word.charAt(0).toUpperCase() + word.slice(1));

            const overrides = getOverrides();
            if (overrides.size) {
                let wordCount = 0;
                text = text.replace(wordRegex, word => {
                    wordCount++;
                    const wordLower = word.toLowerCase();
                    const override = overrides.get(wordLower);
                    if (!override) return word;
                    if (wordCount === 1 && override === wordLower) return word;
                    return override;
                });
            }
        }

        return text;
    }

    function isChannel(value) {
        return !!value && typeof value === "object" && !Array.isArray(value)
            && typeof value.name === "string" && typeof value.type === "number"
            && value.format_type === undefined && value.pack_id === undefined;
    }

    function rewriteChannel(channel) {
        if (!isChannel(channel)) return false;
        if (channel.type === CATEGORY_TYPE) return false;
        if (UNRESTRICTED_TYPES.has(channel.type) && !settings.patchUnrestricted) return false;

        const renamed = patchText(channel.name);
        if (renamed === channel.name) return false;
        channel.name = renamed;
        return true;
    }

    function rewriteChannels(value) {
        let changed = false;
        if (Array.isArray(value)) {
            for (const item of value) if (rewriteChannel(item)) changed = true;
        } else if (value && typeof value === "object") {
            for (const entry of Object.values(value)) if (rewriteChannel(entry)) changed = true;
        }
        return changed;
    }

    function rewriteResponse(data) {
        let changed = false;
        if (isChannel(data)) changed = rewriteChannel(data);

        const stack = [data];
        while (stack.length) {
            const current = stack.pop();
            if (!current || typeof current !== "object") continue;

            if (Array.isArray(current)) {
                for (const item of current) {
                    if (isChannel(item)) changed = rewriteChannel(item) || changed;
                    else if (item && typeof item === "object") stack.push(item);
                }
                continue;
            }

            for (const [key, value] of Object.entries(current)) {
                if ((key === "channels" || key === "mention_channels") && value) {
                    if (rewriteChannels(value)) changed = true;
                    continue;
                }
                if (value && typeof value === "object") stack.push(value);
            }
        }

        return changed;
    }

    // ---- DIAGNOSTIC STATE ----
    const diag = {
        version: "3.1.0",
        loadTs: Date.now(),
        gateway: {},
        hooked: [],
        missing: [],
        fired: {},
        restPaths: [],
        restChanged: 0,
        restErr: null,
        store: null,
        enqueue: null,
        ready: null
    };
    function persist() {
        try { phoenix.storage.set("diag", diag); } catch (e) {}
    }
    persist(); // load marker — proves the plugin ran and when.

    // 1. Which gateway hook points actually exist in this build.
    const eventNames = [
        "ready", "userUpdate", "messageCreate", "messageUpdate", "messageDelete",
        "messageDeleteBulk", "guildCreate", "guildUpdate", "channelCreate",
        "channelUpdate", "channelDelete", "guildEmojisUpdate"
    ];
    for (const name of eventNames) {
        let present = false;
        try { present = !!phoenix.gateway[name]; } catch (e) {}
        diag.gateway[name] = present;
    }

    // 2. Robust channel extraction: payloads may wrap the channel, carry a
    //    channels array, or be the channel object directly.
    function extractChannels(payload) {
        if (!payload || typeof payload !== "object") return null;
        if (payload.channel && typeof payload.channel === "object") return [payload.channel];
        if (Array.isArray(payload.channels)) return payload.channels;
        if (typeof payload.name === "string" && typeof payload.type === "number") return [payload];
        if (payload.mention_channels) return payload.mention_channels;
        if (payload.resolved && payload.resolved.channels) return payload.resolved.channels;
        return null;
    }

    const channelEvents = [
        "channelCreate", "channelUpdate", "guildCreate", "guildUpdate",
        "messageCreate", "messageUpdate"
    ];
    for (const event of channelEvents) {
        const sig = phoenix.gateway[event];
        if (!sig) { diag.missing.push(event); continue; }
        diag.hooked.push(event);
        phoenix.hook(sig, {
            before(payload) {
                const entry = diag.fired[event] || (diag.fired[event] = { count: 0, changed: 0 });
                entry.count += 1;
                const channels = extractChannels(payload);
                if (channels && rewriteChannels(channels)) entry.changed += 1;
                persist();
            }
        });
    }

    // 3. Hook ready: record its shape, rewrite any guild channels it carries,
    //    and report whether the rewrite actually changed names.
    const readySig = phoenix.gateway["ready"];
    if (readySig) {
        phoenix.hook(readySig, {
            before(payload) {
                let channelsChanged = 0;
                let channelSample = null;
                diag.ready = {
                    topKeys: payload && typeof payload === "object" ? Object.keys(payload).slice(0, 30) : [],
                    hasGuilds: !!(payload && payload.guilds),
                    guildCount: Array.isArray(payload && payload.guilds) ? payload.guilds.length : -1,
                    channelsChanged: 0,
                    channelSample: null
                };
                if (payload && Array.isArray(payload.guilds)) {
                    for (const guild of payload.guilds) {
                        if (guild && Array.isArray(guild.channels)) {
                            if (!channelSample && guild.channels.length) {
                                channelSample = guild.channels.slice(0, 4).map(c => ({
                                    name: c && typeof c.name === "string" ? c.name : null,
                                    type: c && typeof c.type === "number" ? c.type : null
                                }));
                            }
                            if (rewriteChannels(guild.channels)) channelsChanged += 1;
                        }
                    }
                }
                diag.ready.channelsChanged = channelsChanged;
                diag.ready.channelSample = channelSample;
                persist();
            }
        });
    }

    // 4. Catch-all REST: log every response path and rewrite channel names.
    try {
        phoenix.discord.onResponse({}, response => {
            try {
                if (diag.restPaths.length < 80) {
                    diag.restPaths.push(response.method + " " + response.path + " " + response.status);
                }
                const data = response.json();
                if (data && rewriteResponse(data)) {
                    diag.restChanged += 1;
                    persist();
                    return { body: data };
                }
            } catch (e) {}
            persist();
        });
    } catch (e) {
        diag.restErr = String((e && e.message) || e);
    }

    // 5. Re-feed route: read the cached channels from the store, rename them,
    //    and enqueue channelUpdate events so the client re-renders the list.
    //    The channels table is (k TEXT, v BLOB); CAST(v AS TEXT) returns the
    //    JSON as a string. stores.sql returns a Promise, so this awaits it.
    (async () => {
        try {
            const rows = await phoenix.stores.sql(
                "SELECT k, CAST(v AS TEXT) AS v FROM channels"
            );
            let renamed = 0;
            let enqueued = 0;
            let enqueueErr = null;

            if (Array.isArray(rows)) {
                for (const row of rows) {
                    let channel;
                    try { channel = JSON.parse(row.v); } catch (e) { continue; }
                    if (!isChannel(channel)) continue;
                    if (!rewriteChannel(channel)) continue;
                    renamed += 1;

                    // Store key is zero-padded "guild:channel"; derive guild_id.
                    const parts = String(row.k || "").split(":");
                    const guildId = parts.length === 2 ? parts[0].replace(/^0+/, "") : null;

                    try {
                        phoenix.enqueue(phoenix.gateway.channelUpdate, {
                            id: channel.id,
                            type: channel.type,
                            name: channel.name,
                            guild_id: guildId || channel.guild_id || null
                        });
                        enqueued += 1;
                    } catch (e) {
                        enqueueErr = String((e && e.message) || e);
                    }
                }
            }

            diag.store = {
                rowCount: Array.isArray(rows) ? rows.length : -1,
                renamed,
                enqueued,
                enqueueErr
            };
        } catch (e) {
            diag.store = { error: String((e && e.message) || e) };
        }
        persist();
    })();

    phoenix.onUnload(() => {
        persist();
    });
})();