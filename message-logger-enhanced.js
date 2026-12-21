// @description Logs deleted, edited, and ghost-pinged messages, caches sent messages in memory, and lets you browse, import, and export the logs.
// @version 1.0.1
// @author Mr2Fast
// @permissions gateway discord http

/*
 * Original: MessageLoggerEnhanced — "Improves MessageLogger with edited message history, ghost ping
 * detection and more." The source records no version number, so none is claimed here.
 * Authors: Devs.Aria and EquicordDevs.keircn (a Vencord plugin; Copyright 2023/2024 Vendicated and
 * contributors, GPL-3.0-or-later).
 *
 * What it does:
 *   Caches sent messages in memory, then records them when they get deleted, edited, or ghost-pinged
 *   (you were pinged but the message was removed). Stores the logs so you can browse them, import and
 *   export them, re-insert deleted messages back into the channel, and blacklist/whitelist ids from the
 *   context menu. This is an enhancement over the base MessageLogger.
 *
 * How it works (Phoenix port):
 *   - gateway: messageCreate/messageUpdate cache sent messages; messageDelete/messageDeleteBulk record
 *     deletions and ghost pings; a guildCreate hook learns server names; a ready hook captures the
 *     signed-in user id.
 *   - discord.onResponse on the channel-messages list re-inserts saved deleted messages and attaches
 *     edit history to loaded messages (the original's reAddDeletedMessages).
 *   - Logs live in phoenix.storage as one JSON object keyed by message id (the original's IndexedDB).
 *   - The log browser is phoenix.ui.openPage built from select/field/switch/text/code/buttons sections.
 *   - Context menus use phoenix.ui.addMessageAction (message menu) and addMenuAction (user/channel/guild).
 *     The dynamic "Move X to List / Remove X From List" labels only apply to the user/channel/guild
 *     menus (via relabel); the message menu shows fixed Blacklist/Whitelist labels instead.
 *   - "Hide From Message Loggers" deletes the message and posts a replacement (phoenix.discord).
 *
 * Limitations (not ported, and why):
 *   - IndexedDB -> phoenix.storage. No indexes or transactions; every write reads and rewrites the whole
 *     value. messageLimit / time-based cleanup still work, just slower on huge logs.
 *   - The MessageStore.getMessage patch has no counterpart here. A deleted message is only logged when
 *     it is already in the in-memory cache; uncached messages cannot be fetched back from the store, so
 *     they are skipped on delete.
 *   - Native filesystem is gone. phoenix.native exposes no fs helpers, so there is no image-cache folder,
 *     no "open in folder", and no file picker. saveImages fetches attachments with phoenix.fetch and keeps
 *     them as text in storage: binary round-trips lossily through text(), nothing is written to disk, and
 *     the text viewer cannot render an image.
 *   - The React logs modal (styled tabs, message components, grouping) -> phoenix.ui.openPage sections.
 *     Changing a control re-opens the page, which loses focus and scroll position.
 *   - Mute checks (ignoreMutedGuilds / ignoreMutedCategories / ignoreMutedChannels): UserGuildSettingsStore
 *     has no counterpart, so those settings are kept but act as no-ops.
 *   - The base MessageLogger's ignoreUsers / ignoreChannels / ignoreGuilds lists are not readable here and
 *     are treated as empty.
 *   - Current-channel detection (SelectedChannelStore) uses phoenix.here()?.channelId; DM detection treats
 *     guild_id == null as a DM.
 *   - reAddDeletedMessages re-inserts every saved deleted message for the channel (channelStart and
 *     channelEnd are treated as true) because the REST response does not expose pagination boundaries.
 *   - Export copies the JSON to the clipboard and Import pastes it into a field, instead of file streams.
 *   - Guild-folder ids (SortedGuildStore) have no counterpart, so the Folder menu entry is dropped.
 */

(() => {
    "use strict";

    // ---- constants preserved from the source ----
    const DISCORD_EPOCH = 14200704e5;
    const CLEANUP_COOLDOWN = 60 * 1000;
    const EPHEMERAL = 64;
    const DBMessageStatus = { DELETED: "DELETED", EDITED: "EDITED", GHOST_PINGED: "GHOST_PINGED" };
    const RECORDS_KEY = "message-logger-records";
    const IMAGES_KEY = "message-logger-images";
    const DEFAULT_ATTACHMENT_FILE_EXTENSIONS = "png,jpg,jpeg,gif,webp,mp4,webm,mp3,ogg,wav";
    const DEFAULT_IMAGE_CACHE_DIR = "savedImages";
    const EXPORT_FILENAME = "message-logger-logs-idb.json";

    // list.ts: extensions the original refuses to cache.
    const blockedExts = [
        "com", "exe", "dll", "ocx", "ps1", "ps1xml", "ps2", "ps2xml", "psc1", "psc2",
        "msh", "msh1", "msh2", "mshxml", "msh1xml", "msh2xml", "js", "jse", "vbs", "vb",
        "vbe", "cmd", "bat", "hta", "inf", "reg", "pif", "scr", "cpl", "scf", "msc",
        "pol", "hlp", "chm", "ws", "wsf", "wsc", "wsh", "jar", "z", "bz2", "cab", "tar",
        "ace", "msi", "msp", "mst", "msu", "ppkg", "bak", "tmp", "ost", "pst", "pkg",
        "iso", "img", "vhd", "vhdx", "application", "lock", "lck", "sln", "cs", "csproj",
        "resx", "config", "resources", "pdb", "manifest", "doc", "dot", "wbk", "xls",
        "xlt", "xlm", "xla", "ppt", "pot", "pps", "ade", "adp", "mdb", "cdb", "mda",
        "mdn", "mdt", "mdf", "mde", "ldb", "wps", "xlsb", "xlam", "xll", "xlw", "ppam"
    ];

    // ---- settings (defaults and meanings preserved from settings.tsx) ----
    const settings = phoenix.settings.define({
        saveMessages: { type: "switch", title: "Save Messages", description: "Cache sent messages in memory so deleted and edited ones can be logged.", default: true },
        saveImages: { type: "switch", title: "Save Images", description: "Best-effort cache of attachments. Stored as text in storage (no native filesystem, binary is lossy).", default: false },
        sortNewest: { type: "switch", title: "Sort Newest First", description: "Show the newest logged messages first in the log browser.", default: true },
        cacheMessagesFromServers: { type: "switch", title: "Cache Messages From Servers", description: "Cache every server message, not just whitelisted ones and DMs. Needed so deleted server messages can be logged; the in-memory cache is capped by Cache Limit.", default: true },
        ignoreBots: { type: "switch", title: "Ignore Bots", description: "Skip logging messages from bots.", default: false },
        ignoreWebhooks: { type: "switch", title: "Ignore Webhooks", description: "Skip logging webhook messages.", default: false },
        ignoreSelf: { type: "switch", title: "Ignore My Messages", description: "Skip logging your own messages.", default: false },
        ignoreMutedGuilds: { type: "switch", title: "Ignore Muted Guilds", description: "No-op in this port: UserGuildSettingsStore has no counterpart.", default: false },
        ignoreMutedCategories: { type: "switch", title: "Ignore Muted Categories", description: "No-op in this port: UserGuildSettingsStore has no counterpart.", default: false },
        ignoreMutedChannels: { type: "switch", title: "Ignore Muted Channels", description: "No-op in this port: UserGuildSettingsStore has no counterpart.", default: false },
        alwaysLogDirectMessages: { type: "switch", title: "Always Log Direct Messages", description: "Always log DMs regardless of the whitelist.", default: true },
        alwaysLogCurrentChannel: { type: "switch", title: "Always Log Current Channel", description: "Always log the channel you are currently in.", default: false },
        permanentlyRemoveLogByDefault: { type: "switch", title: "Permanently Remove Log By Default", description: "The remove-history action deletes permanently by default.", default: false },
        hideMessageFromMessageLoggers: { type: "switch", title: "Hide Message From Message Loggers", description: "Add a delete-and-replace action for your own messages.", default: true },
        hideMessageFromMessageLoggersDeletedMessage: { type: "text", title: "Hidden Message Replacement", description: "Content posted in place of a message hidden from message loggers.", default: "" },
        messagesToDisplayAtOnceInLogs: { type: "number", title: "Messages Displayed At Once", description: "How many messages the log browser shows per page.", default: 20 },
        messageLimit: { type: "number", title: "Message Limit", description: "Maximum messages stored; the oldest are trimmed. 0 means unlimited.", default: 0 },
        attachmentSizeLimitInMegabytes: { type: "number", title: "Attachment Size Limit (MB)", description: "Maximum attachment size to cache.", default: 10 },
        attachmentFileExtensions: { type: "text", title: "Attachment File Extensions", description: "Comma-separated allowed extensions. Blocked extensions are filtered out.", default: DEFAULT_ATTACHMENT_FILE_EXTENSIONS },
        cacheLimit: { type: "number", title: "Cache Limit", description: "Maximum messages kept in the in-memory cache.", default: 100 },
        timeBasedCleanupMinutes: { type: "number", title: "Time-Based Cleanup (minutes)", description: "Delete server messages older than this many minutes. 0 means off.", default: 0 },
        preserveCurrentChannel: { type: "switch", title: "Preserve Current Channel", description: "Keep the current channel's messages during time-based cleanup.", default: false },
        whitelistedIds: { type: "text", title: "Whitelisted IDs", description: "Comma-separated ids to always log.", default: "" },
        blacklistedIds: { type: "text", title: "Blacklisted IDs", description: "Comma-separated ids to skip.", default: "" },
        clearLogsOnRestart: { type: "switch", title: "Clear Logs On Restart", description: "Clear the log database once on startup.", default: false },
        showLogsButton: { type: "switch", title: "Show Logs Button", description: "Add an Open Logs button to the header.", default: true },
        openLogsBtn: { type: "button", title: "Open Logs", onPress() { openLogModal(); } },
        clearLogsBtn: { type: "button", title: "Clear Logs", onPress() { clearLogs(true); } },
        importLogsBtn: { type: "button", title: "Import Logs", onPress() { importLogs(); } },
        exportLogsBtn: { type: "button", title: "Export Logs", onPress() { exportLogs(); } }
    });

    // ---- state ----
    let myId = null;                 // signed-in user id, learned from the ready hook / here()
    let didClearLogsOnStartup = false;
    let lastCleanupTime = 0;
    const handledMessageIds = new Set();   // dedupe delete handling
    const authorNames = new Map();         // userId -> display name (for the log viewer)
    const channelGuild = new Map();        // channelId -> guildId
    const channelNames = new Map();
    const guildNames = new Map();
    const removables = [];                  // cleanup callbacks for onUnload

    // log-browser state
    let logQuery = "";
    let logTab = DBMessageStatus.DELETED;
    let logSortNewest = settings.sortNewest;
    let logDisplayCount = settings.messagesToDisplayAtOnceInLogs;
    let logPage = null;
    let renderGen = 0;

    // ---- LimitedMap (utils/LimitedMap.ts) ----
    class LimitedMap {
        constructor() { this.map = new Map(); }
        get(key) { return this.map.get(key); }
        set(key, value) {
            const limit = settings.cacheLimit;
            if (limit > 0 && this.map.size >= limit) {
                const oldest = this.map.keys().next().value;
                if (oldest !== undefined) this.map.delete(oldest);
            }
            this.map.set(key, value);
        }
        clear() { this.map.clear(); }
    }
    const cacheSentMessages = new LimitedMap();

    // ---- small helpers ----
    function currentChannelId() {
        try { const h = phoenix.here ? phoenix.here() : null; return h && h.channelId ? h.channelId : null; }
        catch (e) { return null; }
    }

    function toast(text, danger) {
        try {
            phoenix.ui.notify({ title: "Message Logger", body: text, accent: danger ? 0xFFFF0000 : undefined });
        } catch (e) {
            try { phoenix.ui.toast(text); } catch (e2) { /* nothing left to try */ }
        }
    }

    function getHost(url) {
        const m = /^https?:\/\/([^/?#]+)/i.exec(url ?? "");
        return m ? m[1].toLowerCase() : "";
    }

    function getFileExtension(str) {
        const m = /(\.[a-zA-Z0-9]+)(?:\?.*)?$/.exec(str ?? "");
        return m ? m[1] : null;
    }

    // ---- storage: one JSON object keyed by message id (replaces IndexedDB) ----
    function readRecords() {
        try {
            const obj = phoenix.storage.get(RECORDS_KEY);
            return obj && typeof obj === "object" ? obj : {};
        } catch (e) { return {}; }
    }
    function writeRecords(obj) {
        try { phoenix.storage.set(RECORDS_KEY, obj); } catch (e) { /* storage full or unavailable */ }
    }
    function readImages() {
        try {
            const obj = phoenix.storage.get(IMAGES_KEY);
            return obj && typeof obj === "object" ? obj : {};
        } catch (e) { return {}; }
    }
    function writeImages(obj) {
        try { phoenix.storage.set(IMAGES_KEY, obj); } catch (e) { /* ignore */ }
    }

    function getAllRecords() { return Object.values(readRecords()); }
    function countMessages() { return Object.keys(readRecords()).length; }
    function countByStatus(status) { return getAllRecords().filter(r => r.status === status).length; }
    function getMessagesByStatus(status) { return getAllRecords().filter(r => r.status === status); }
    function getMessagesForChannel(channelId) { return getAllRecords().filter(r => r.channel_id === channelId); }
    function getMessagesByChannelAndAfterTimestamp(channelId, timestamp) {
        return getAllRecords().filter(r => r.channel_id === channelId && r.message && r.message.timestamp >= timestamp);
    }
    function getOldestMessages(limit) {
        return getAllRecords()
            .sort((a, b) => {
                const ta = a.message && a.message.timestamp;
                const tb = b.message && b.message.timestamp;
                if (ta < tb) return -1;
                if (ta > tb) return 1;
                return 0;
            })
            .slice(0, limit);
    }
    function getOlderThanTimestampForGuilds(cutoff, currentCh, preserve) {
        return getAllRecords().filter(r => {
            if (!r.message || !(r.message.timestamp < cutoff)) return false;
            const gid = r.message.guild_id ?? guildIdForChannel(r.channel_id);
            if (gid == null) return false; // guild messages only
            if (preserve && currentCh != null && r.channel_id === currentCh) return false;
            return true;
        });
    }

    function addRecord(message, status) {
        const records = readRecords();
        records[message.id] = { message_id: message.id, channel_id: message.channel_id, status, message };
        writeRecords(records);
    }

    function deleteRecord(id) {
        const records = readRecords();
        delete records[id];
        writeRecords(records);
    }

    function bulkAdd(messages) {
        const records = readRecords();
        for (const m of messages) {
            try {
                if (!m || !m.id || !m.channel_id || !m.timestamp) continue;
                const cleaned = cleanupMessage(m, true);
                const status = getMessageStatus(cleaned);
                if (!status) continue;
                records[cleaned.id] = { message_id: cleaned.id, channel_id: cleaned.channel_id, status, message: cleaned };
            } catch (e) { /* skip bad record */ }
        }
        writeRecords(records);
    }

    function bulkDelete(ids) {
        const records = readRecords();
        for (const id of ids) delete records[id];
        writeRecords(records);
    }

    function clearLogs(showToast) {
        try {
            phoenix.storage.delete(RECORDS_KEY);
            cacheSentMessages.clear();
        } catch (e) { /* ignore */ }
        if (showToast) toast("Cleared message log database and cache.");
    }

    // ---- name / id lookups (best-effort; ChannelStore/GuildStore have no direct counterpart) ----
    function guildIdForChannel(channelId) {
        if (!channelId) return null;
        if (channelGuild.has(channelId)) return channelGuild.get(channelId);
        try {
            const rows = phoenix.stores && phoenix.stores.sql
                ? phoenix.stores.sql("SELECT guild_id FROM channels WHERE id = ?", channelId)
                : null;
            if (rows && rows.length) {
                const gid = rows[0].guild_id ?? null;
                channelGuild.set(channelId, gid);
                return gid;
            }
        } catch (e) { /* table or column unknown */ }
        return null;
    }

    function channelNameFor(channelId) {
        if (!channelId) return "?";
        if (channelNames.has(channelId)) return channelNames.get(channelId);
        try {
            const rows = phoenix.stores && phoenix.stores.sql
                ? phoenix.stores.sql("SELECT name FROM channels WHERE id = ?", channelId)
                : null;
            if (rows && rows.length && rows[0].name) { channelNames.set(channelId, rows[0].name); return rows[0].name; }
        } catch (e) { /* ignore */ }
        return channelId;
    }

    function guildNameFor(guildId) {
        if (!guildId) return null;
        if (guildNames.has(guildId)) return guildNames.get(guildId);
        try {
            const rows = phoenix.stores && phoenix.stores.sql
                ? phoenix.stores.sql("SELECT name FROM guilds WHERE id = ?", guildId)
                : null;
            if (rows && rows.length && rows[0].name) { guildNames.set(guildId, rows[0].name); return rows[0].name; }
        } catch (e) { /* ignore */ }
        return guildId;
    }

    function authorNameFor(message) {
        const a = message && message.author;
        if (!a) return "?";
        return a.globalName ?? a.username ?? a.id ?? "?";
    }

    // ---- cleanup (utils/cleanUp.ts) ----
    function stripTransientRenderState(message) {
        delete message.customRenderedContent;
        delete message.__messageloggerDiff;
        delete message.__messageloggerDiffKey;
        delete message.__messageloggerAggregated;
        delete message.__messageloggerLastAppliedKey;
    }

    function cleanupMessage(message, removeDetails) {
        if (removeDetails === undefined) removeDetails = true;
        let ret;
        try {
            ret = typeof message.toJS === "function" ? JSON.parse(JSON.stringify(message.toJS())) : { ...message };
        } catch (e) { ret = { ...message }; }
        stripTransientRenderState(ret);
        if (removeDetails && ret.author) {
            ret.author.phone = undefined;
            ret.author.email = undefined;
        }
        ret.ghostPinged = ret.mentioned ?? isGhostPinged(message);
        ret.guildId = ret.guild_id ?? guildIdForChannel(ret.channel_id);
        ret.embeds = (ret.embeds ?? []).map(cleanupEmbed);
        ret.deleted = ret.deleted ?? false;
        ret.deletedTimestamp = ret.deleted ? new Date().toISOString() : undefined;
        ret.editHistory = ret.editHistory ?? [];
        if (ret.type === 19) {
            ret.message_reference = message.message_reference || message.messageReference;
            if (ret.message_reference) {
                if (message.referenced_message) {
                    ret.referenced_message = cleanupMessage(message.referenced_message);
                } else {
                    // MessageStore.getMessage has no counterpart; fall back to the in-memory cache.
                    const cached = cacheSentMessages.get(`${ret.message_reference.channel_id},${ret.message_reference.message_id}`);
                    if (cached) ret.referenced_message = cleanupMessage(cached);
                }
            }
        }
        return ret;
    }

    function cleanUpCachedMessage(message) {
        const ret = cleanupMessage(message, false);
        ret.ourCache = true;
        return ret;
    }

    function cleanupEmbed(embed) {
        if (!embed || !embed.id) return embed; // already cleaned
        const ret = {};
        if (typeof embed.rawTitle === "string") ret.title = embed.rawTitle;
        if (typeof embed.rawDescription === "string") ret.description = embed.rawDescription;
        if (typeof embed.referenceId !== "undefined") ret.reference_id = embed.referenceId;
        if (typeof embed.type !== "undefined") ret.type = embed.type;
        if (typeof embed.url !== "undefined") ret.url = embed.url;
        if (typeof embed.provider === "object") ret.provider = { name: embed.provider.name, url: embed.provider.url };
        if (typeof embed.footer === "object") ret.footer = { text: embed.footer.text, icon_url: embed.footer.iconURL, proxy_icon_url: embed.footer.iconProxyURL };
        if (typeof embed.author === "object") ret.author = { name: embed.author.name, url: embed.author.url, icon_url: embed.author.iconURL, proxy_icon_url: embed.author.iconProxyURL };
        if (typeof embed.timestamp === "object" && embed.timestamp._isAMomentObject) ret.timestamp = embed.timestamp.milliseconds();
        if (typeof embed.thumbnail === "object") {
            if (typeof embed.thumbnail.proxyURL === "string" || (typeof embed.thumbnail.url === "string" && !embed.thumbnail.url.endsWith("?format=jpeg"))) {
                ret.thumbnail = {
                    url: embed.thumbnail.url,
                    proxy_url: typeof embed.thumbnail.proxyURL === "string" ? embed.thumbnail.proxyURL.split("?format")[0] : undefined,
                    width: embed.thumbnail.width,
                    height: embed.thumbnail.height
                };
            }
        }
        if (typeof embed.image === "object") {
            ret.image = { url: embed.image.url, proxy_url: embed.image.proxyURL, width: embed.image.width, height: embed.image.height };
        }
        if (typeof embed.video === "object") {
            ret.video = { url: embed.video.url, proxy_url: embed.video.proxyURL, width: embed.video.width, height: embed.video.height };
        }
        if (Array.isArray(embed.fields) && embed.fields.length) {
            ret.fields = embed.fields.map(e => ({ name: e.rawName, value: e.rawValue, inline: e.inline }));
        }
        return ret;
    }

    function cleanupUserObject(user) {
        return {
            discriminator: user.discriminator,
            username: user.username,
            avatar: user.avatar,
            id: user.id,
            bot: user.bot,
            public_flags: typeof user.publicFlags !== "undefined" ? user.publicFlags : user.public_flags
        };
    }

    // ---- misc predicates (utils/misc.ts) ----
    function isGhostPinged(message) {
        return (message && message.ghostPinged) || (message && message.deleted && hasPingged(message));
    }

    function hasPingged(message) {
        if (!message) return false;
        return !!(message.mention_everyone || (message.mentions && message.mentions.find(m => (typeof m === "string" ? m : m.id) === myId)));
    }

    function getMessageStatus(message) {
        if (isGhostPinged(message)) return DBMessageStatus.GHOST_PINGED;
        if (message.deleted) return DBMessageStatus.DELETED;
        if (message.editHistory && message.editHistory.length) return DBMessageStatus.EDITED;
        return null; // the original throws; we skip instead
    }

    function sortMessagesByDate(a, b) {
        if (a < b) return 1;
        if (a > b) return -1;
        return 0;
    }

    function findLastIndex(array, predicate) {
        let l = array.length;
        while (l--) {
            if (predicate(array[l], l, array)) return l;
        }
        return -1;
    }

    // ---- shouldIgnore (utils/index.ts), adapted: base MessageLogger lists are unreadable here ----
    function shouldIgnore(args) {
        try {
            const channelId = args.channelId;
            const authorId = args.authorId;
            let guildId = args.guildId;
            if (channelId && guildId == null) guildId = guildIdForChannel(channelId);

            const isEphemeral = ((args.flags ?? 0) & EPHEMERAL) === EPHEMERAL;
            if (isEphemeral) return true;

            const ignoreBots = settings.ignoreBots;
            const ignoreSelf = settings.ignoreSelf;
            const ignoreWebhooks = settings.ignoreWebhooks;

            if (ignoreSelf && authorId === myId) return true;
            if (settings.alwaysLogDirectMessages && (guildIdForChannel(channelId) ?? guildId) == null) return false;

            const shouldLogCurrentChannel = settings.alwaysLogCurrentChannel && currentChannelId() === channelId;

            const ids = [authorId, channelId, guildId];
            const whitelistedIds = getList("whitelistedIds");
            const isWhitelisted = whitelistedIds.some(e => ids.includes(e));
            const isAuthorWhitelisted = whitelistedIds.includes(authorId);
            const isChannelWhitelisted = whitelistedIds.includes(channelId);
            const isGuildWhitelisted = whitelistedIds.includes(guildId);

            // base MessageLogger ignoreUsers/ignoreChannels/ignoreGuilds are not readable here.
            const blacklistedIds = getList("blacklistedIds");
            const isBlacklisted = blacklistedIds.some(e => ids.includes(e));
            const isAuthorBlacklisted = blacklistedIds.includes(authorId);
            const isChannelBlacklisted = blacklistedIds.includes(channelId);

            if (ignoreBots && args.bot && !isAuthorWhitelisted) return true;
            if (ignoreWebhooks && args.webhookId && !isAuthorWhitelisted) return true;
            if (args.ghostPinged) return false;

            if (isAuthorWhitelisted) return false;
            if (isAuthorBlacklisted) return true;
            if (isChannelWhitelisted) return false;
            if (isChannelBlacklisted) return true;
            if (shouldLogCurrentChannel) return false;
            if (isWhitelisted) return false;
            if (args.isCachedByUs && (!settings.cacheMessagesFromServers && guildId != null && !isGuildWhitelisted)) return true;
            if (isBlacklisted && (!isAuthorWhitelisted || !isChannelWhitelisted)) return true;

            // mute checks are no-ops (UserGuildSettingsStore has no counterpart)
            return false;
        } catch (e) { return false; }
    }

    function getList(key) {
        const raw = settings[key] ?? "";
        return raw.split(",").map(s => s.trim()).filter(Boolean);
    }

    function setList(key, list) {
        try { settings[key] = list.join(","); } catch (e) { /* setting may be read-only */ }
    }

    function addToXAndRemoveFromOpposite(listType, id) {
        const opposite = listType === "blacklistedIds" ? "whitelistedIds" : "blacklistedIds";
        const list = getList(listType);
        if (!list.includes(id)) list.push(id);
        setList(listType, list);
        const opp = getList(opposite).filter(x => x !== id);
        setList(opposite, opp);
    }

    function removeFromX(listType, id) {
        setList(listType, getList(listType).filter(x => x !== id));
    }

    // ---- addMessage (LoggedMessageManager.ts) ----
    async function addMessage(message, status, currentCh) {
        try {
            if (settings.saveImages && status === DBMessageStatus.DELETED) {
                await cacheMessageImages(message);
            }
            const cleaned = cleanupMessage(message, true);
            addRecord(cleaned, status);

            if (settings.timeBasedCleanupMinutes > 0) {
                const now = Date.now();
                if (now - lastCleanupTime > CLEANUP_COOLDOWN) {
                    lastCleanupTime = now;
                    const cutoff = new Date(now - settings.timeBasedCleanupMinutes * 60 * 1000).toISOString();
                    const old = getOlderThanTimestampForGuilds(cutoff, currentCh, settings.preserveCurrentChannel);
                    if (old.length > 0) {
                        if (phoenix.log) phoenix.log.info(`Deleting ${old.length} old server messages older than ${settings.timeBasedCleanupMinutes} minutes`);
                        bulkDelete(old.map(m => m.message_id));
                    }
                }
            }

            if (settings.messageLimit > 0) {
                const count = countMessages();
                if (count > settings.messageLimit) {
                    const toDelete = count - settings.messageLimit;
                    if (toDelete <= 0 || toDelete >= settings.messageLimit) return;
                    const oldest = getOldestMessages(toDelete);
                    bulkDelete(oldest.map(m => m.message_id));
                }
            }
        } catch (e) { /* keep the runtime alive */ }
    }

    // ---- saveImages (best-effort; no native filesystem) ----
    function isAttachmentGoodToCache(attachment, fileExtension) {
        const limitMB = settings.attachmentSizeLimitInMegabytes;
        if (attachment.size != null && limitMB > 0 && attachment.size > limitMB * 1024 * 1024) return false;
        const extStr = (settings.attachmentFileExtensions ?? "").trim();
        if (extStr === "") return true;
        const allowed = extStr.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
        let ext = fileExtension ?? "";
        if (ext.startsWith(".")) ext = ext.slice(1);
        ext = ext.toLowerCase();
        // filter out blocked extensions (the original validates against blockedExts)
        if (blockedExts.includes(ext)) return false;
        return allowed.includes(ext);
    }

    async function cacheMessageImages(message) {
        try {
            const attachments = Array.isArray(message.attachments) ? message.attachments : [];
            const images = readImages();
            for (const att of attachments) {
                if (!att || !att.url) continue;
                const fileExtension = getFileExtension(att.filename ?? att.url)
                    ?? (att.content_type && att.content_type.split("/")[1] ? "." + att.content_type.split("/")[1] : ".png");
                if (!isAttachmentGoodToCache(att, fileExtension)) continue;
                const host = getHost(att.url);
                if (host !== "cdn.discordapp.com" && host !== "media.discordapp.net") continue; // no `permissions: http`
                try {
                    const res = await phoenix.fetch(att.url);
                    if (!res.ok) continue;
                    images[att.id] = {
                        id: att.id,
                        filename: att.filename ?? null,
                        url: att.url,
                        size: att.size ?? null,
                        content_type: att.content_type ?? null,
                        data: res.text() // binary round-trips lossily through text()
                    };
                } catch (e) { /* skip this attachment */ }
            }
            writeImages(images);
        } catch (e) { /* keep the runtime alive */ }
    }

    // ---- reAddDeletedMessages (utils/index.ts) ----
    function reAddDeletedMessages(messages, deletedMessages, channelStart, channelEnd) {
        if (!messages.length || !deletedMessages || !deletedMessages.length) return;
        const IDs = [];
        const savedIDs = [];
        for (let i = 0; i < messages.length; i++) {
            IDs.push({ id: messages[i].id, time: (parseInt(messages[i].id) / 4194304) + DISCORD_EPOCH });
        }
        for (let i = 0; i < deletedMessages.length; i++) {
            const record = deletedMessages[i];
            if (!record) continue;
            savedIDs.push({ id: record.id, time: (parseInt(record.id) / 4194304) + DISCORD_EPOCH, message: record });
        }
        savedIDs.sort((a, b) => a.time - b.time);
        if (!savedIDs.length) return;
        const lowestTime = IDs[IDs.length - 1].time;
        const highestTime = IDs[0].time;
        const lowestIDX = channelEnd ? 0 : savedIDs.findIndex(e => e.time > lowestTime);
        if (lowestIDX === -1) return;
        const highestIDX = channelStart ? savedIDs.length - 1 : findLastIndex(savedIDs, e => e.time < highestTime);
        if (highestIDX === -1) return;
        const reAddIDs = savedIDs.slice(lowestIDX, highestIDX + 1);
        reAddIDs.push(...IDs);
        reAddIDs.sort((a, b) => b.time - a.time);
        for (let i = 0; i < reAddIDs.length; i++) {
            if (messages.findIndex(e => e.id === reAddIDs[i].id) !== -1) continue;
            messages.splice(i, 0, reAddIDs[i].message !== undefined ? reAddIDs[i].message : { id: reAddIDs[i].id });
        }
    }

    // ---- gateway handlers ----
    function messageCreateHandler(payload) {
        try {
            if (!settings.saveMessages) return;
            const guildId = payload.guild_id ?? null;
            if (payload.author) authorNames.set(payload.author.id, payload.author.globalName ?? payload.author.username ?? "?");
            if (payload.channel_id && guildId != null) channelGuild.set(payload.channel_id, guildId);
            if (!settings.cacheMessagesFromServers && guildId != null) {
                const ids = [payload.channel_id, payload.author ? payload.author.id : null, guildId];
                const isWhitelisted = getList("whitelistedIds").some(e => ids.includes(e));
                if (!isWhitelisted) return;
            }
            cacheSentMessages.set(`${payload.channel_id},${payload.id}`, cleanUpCachedMessage(payload));
        } catch (e) { /* ignore */ }
    }

    async function messageUpdateHandler(payload) {
        try {
            const message = payload.message ?? payload;
            const channelId = message.channel_id;
            const id = message.id;
            const cachedMessage = cacheSentMessages.get(`${channelId},${id}`);
            if (shouldIgnore({
                channelId,
                guildId: message.guild_id ?? null,
                authorId: message.author ? message.author.id : null,
                bot: message.author ? message.author.bot : false,
                flags: message.flags,
                ghostPinged: isGhostPinged(message),
                isCachedByUs: cachedMessage ? cachedMessage.ourCache : false,
                webhookId: message.webhook_id ?? null
            })) {
                const cached = cacheSentMessages.get(`${channelId},${id}`);
                if (cached) { cached.editHistory = []; cacheSentMessages.set(`${channelId},${id}`, cached); }
                return;
            }
            let m = null;
            if (cachedMessage != null && message.content != null && cachedMessage.content !== message.content) {
                m = {
                    ...cachedMessage,
                    content: message.content,
                    editHistory: [...(cachedMessage.editHistory ?? []), { content: cachedMessage.content, timestamp: new Date().toISOString() }]
                };
                cacheSentMessages.set(`${channelId},${id}`, m);
            }
            if (m == null || m.channel_id == null || m.editHistory == null || m.editHistory.length === 0) return;
            await addMessage(m, DBMessageStatus.EDITED, currentChannelId());
        } catch (e) { /* ignore */ }
    }

    async function messageDeleteHandler(payload, isBulk) {
        try {
            if (payload.mlDeleted) return;
            if (handledMessageIds.has(payload.id)) return;
            handledMessageIds.add(payload.id);
            const channelId = payload.channel_id;
            const guildId = payload.guild_id ?? null;
            // MessageStore.getMessage has no counterpart; only cached messages can be logged.
            const found = cacheSentMessages.get(`${channelId},${payload.id}`);
            if (found == null) return;
            const message = { ...found, deleted: true };
            const ghostPinged = isGhostPinged(message);
            if (shouldIgnore({
                channelId,
                guildId,
                authorId: message.author ? message.author.id : null,
                bot: message.author ? message.author.bot : false,
                flags: message.flags,
                ghostPinged,
                isCachedByUs: message.ourCache ?? false,
                webhookId: message.webhook_id ?? null
            })) {
                return;
            }
            if (message.channel_id == null || !message.deleted) return;
            if (isBulk) return message;
            await addMessage(message, ghostPinged ? DBMessageStatus.GHOST_PINGED : DBMessageStatus.DELETED, currentChannelId());
        } finally {
            handledMessageIds.delete(payload.id);
        }
    }

    async function messageDeleteBulkHandler(payload) {
        const messages = [];
        for (const id of payload.ids) {
            const msg = await messageDeleteHandler({ id, channel_id: payload.channel_id, guild_id: payload.guild_id, isBulk: true }, true);
            if (msg) messages.push(msg);
        }
        bulkAdd(messages);
        if (messages.length > 0 && settings.timeBasedCleanupMinutes > 0) {
            const currentCh = currentChannelId();
            const cutoff = new Date(Date.now() - settings.timeBasedCleanupMinutes * 60 * 1000).toISOString();
            const old = getOlderThanTimestampForGuilds(cutoff, currentCh, settings.preserveCurrentChannel);
            if (old.length > 0) {
                if (phoenix.log) phoenix.log.info(`Deleting ${old.length} old server messages older than ${settings.timeBasedCleanupMinutes} minutes (bulk cleanup)`);
                bulkDelete(old.map(m => m.message_id));
            }
        }
    }

    // ---- context-menu actions (utils/contextMenu.tsx) ----
    const IdType = { user: "User", channel: "Channel", guild: "Server" };

    function menuIdFor(ctx) {
        // MenuContext carries the id under `id` and under the name its kind carries.
        if (ctx.target === "user") return ctx.userId ?? ctx.id ?? null;
        if (ctx.target === "channel") return ctx.channelId ?? ctx.id ?? null;
        if (ctx.target === "guild") return ctx.guildId ?? ctx.id ?? null;
        return null;
    }

    function listLabel(listType, id, target) {
        const list = listType === "blacklistedIds" ? "Blacklist" : "Whitelist";
        const opposite = listType === "blacklistedIds" ? "whitelistedIds" : "blacklistedIds";
        const isOppositeBlocked = getList(opposite).includes(id);
        const isBlocked = getList(listType).includes(id);
        const idType = IdType[target];
        if (isOppositeBlocked) return `Move ${idType} to ${list}`;
        if (isBlocked) return `Remove ${idType} From ${list}`;
        return `${list} ${idType}`;
    }

    function messageAuthorId(ctx) {
        const message = ctx.message ?? cacheSentMessages.get(`${ctx.channelId},${ctx.messageId}`);
        return message && message.author ? message.author.id : null;
    }

    function removeMessageAction(ctx) {
        try {
            const message = ctx.message ?? cacheSentMessages.get(`${ctx.channelId},${ctx.messageId}`);
            const id = message ? message.id : ctx.messageId;
            deleteRecord(id);
            handledMessageIds.add(id); // the original dispatches MESSAGE_DELETE with mlDeleted
            if (message && !message.deleted) {
                const key = `${message.channel_id},${message.id}`;
                const cached = cacheSentMessages.get(key);
                if (cached) { cached.editHistory = []; cacheSentMessages.set(key, cached); }
                const records = readRecords();
                if (records[id]) { records[id].message.editHistory = []; writeRecords(records); }
            }
        } catch (e) {
            if (phoenix.log) phoenix.log.error("Failed to remove message", e);
            toast("Failed to remove message. Check console for details.", true);
        }
    }

    function hideFromMessageLoggers(ctx) {
        const message = ctx.message;
        if (!message) return;
        (async () => {
            try {
                await phoenix.discord.delete(`/channels/${message.channel_id}/messages/${message.id}`);
                await phoenix.discord.post(`/channels/${message.channel_id}/messages`, {
                    content: settings.hideMessageFromMessageLoggersDeletedMessage ?? "",
                    tts: false
                });
            } catch (e) { /* ignore */ }
        })();
    }

    function setupMessageAction() {
        if (!phoenix.ui.addMessageAction) return;
        // children is a static array, so the dynamic Move/Remove labels from the original
        // cannot vary per message here; fixed labels with visibility instead.
        const children = [
            {
                label: "Open Logs",
                visible(ctx) { return !!ctx.messageId; },
                onPress(ctx) { openLogModal(); }
            },
            {
                label: "Open Logs For Server",
                visible(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : guildIdForChannel(ctx.channelId);
                    return !!gid;
                },
                onPress(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : guildIdForChannel(ctx.channelId);
                    if (gid) openLogModal("server:" + gid);
                }
            },
            {
                label: "Open Logs For Channel",
                visible(ctx) { return !!(ctx.message ? ctx.message.channel_id : ctx.channelId); },
                onPress(ctx) {
                    const cid = ctx.message ? ctx.message.channel_id : ctx.channelId;
                    if (cid) openLogModal("channel:" + cid);
                }
            },
            {
                label: "Open Logs For User",
                visible(ctx) { return !!messageAuthorId(ctx); },
                onPress(ctx) { const aid = messageAuthorId(ctx); if (aid) openLogModal("user:" + aid); }
            },
            {
                label: "Blacklist Server",
                visible(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : null;
                    return !!gid && !getList("blacklistedIds").includes(gid);
                },
                onPress(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : null;
                    if (gid) addToXAndRemoveFromOpposite("blacklistedIds", gid);
                }
            },
            {
                label: "Whitelist Server",
                visible(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : null;
                    return !!gid && !getList("whitelistedIds").includes(gid);
                },
                onPress(ctx) {
                    const m = ctx.message;
                    const gid = m ? (m.guild_id ?? guildIdForChannel(m.channel_id)) : null;
                    if (gid) addToXAndRemoveFromOpposite("whitelistedIds", gid);
                }
            },
            {
                label: "Blacklist Channel",
                visible(ctx) { const cid = ctx.message ? ctx.message.channel_id : ctx.channelId; return !!cid && !getList("blacklistedIds").includes(cid); },
                onPress(ctx) { const cid = ctx.message ? ctx.message.channel_id : ctx.channelId; if (cid) addToXAndRemoveFromOpposite("blacklistedIds", cid); }
            },
            {
                label: "Whitelist Channel",
                visible(ctx) { const cid = ctx.message ? ctx.message.channel_id : ctx.channelId; return !!cid && !getList("whitelistedIds").includes(cid); },
                onPress(ctx) { const cid = ctx.message ? ctx.message.channel_id : ctx.channelId; if (cid) addToXAndRemoveFromOpposite("whitelistedIds", cid); }
            },
            {
                label: "Blacklist User",
                visible(ctx) { const aid = messageAuthorId(ctx); return !!aid && !getList("blacklistedIds").includes(aid); },
                onPress(ctx) { const aid = messageAuthorId(ctx); if (aid) addToXAndRemoveFromOpposite("blacklistedIds", aid); }
            },
            {
                label: "Whitelist User",
                visible(ctx) { const aid = messageAuthorId(ctx); return !!aid && !getList("whitelistedIds").includes(aid); },
                onPress(ctx) { const aid = messageAuthorId(ctx); if (aid) addToXAndRemoveFromOpposite("whitelistedIds", aid); }
            },
            {
                label: "Remove Message (Permanent)",
                danger: true,
                visible(ctx) { const m = ctx.message; return !!m && !!m.deleted; },
                onPress(ctx) { removeMessageAction(ctx); }
            },
            {
                label: "Remove Message History (Permanent)",
                danger: true,
                visible(ctx) { const m = ctx.message; return !!m && !m.deleted && m.editHistory && m.editHistory.length > 0; },
                onPress(ctx) { removeMessageAction(ctx); }
            },
            {
                label: "Delete Message (Hide From Message Loggers)",
                danger: true,
                visible(ctx) {
                    const m = ctx.message;
                    const uid = ctx.currentUserId ?? myId;
                    return !!(settings.hideMessageFromMessageLoggers && m && !m.deleted && m.author && uid && m.author.id === uid);
                },
                onPress(ctx) { hideFromMessageLoggers(ctx); }
            }
        ];
        const remover = phoenix.ui.addMessageAction({
            label: "Message Logger",
            children
        });
        if (remover) removers.push(remover);
    }

    function setupMenuActions() {
        if (!phoenix.ui.addMenuAction) return;
        const targets = ["user", "channel", "guild"];
        for (const target of targets) {
            const children = [
                { label: `Open Logs For ${IdType[target]}`, onPress(ctx) { const id = menuIdFor(ctx); if (id) openLogModal(target + ":" + id); } },
                { label: "Blacklist", onPress(ctx) { const id = menuIdFor(ctx); if (id) addToXAndRemoveFromOpposite("blacklistedIds", id); } },
                { label: "Whitelist", onPress(ctx) { const id = menuIdFor(ctx); if (id) addToXAndRemoveFromOpposite("whitelistedIds", id); } }
            ];
            const remover = phoenix.ui.addMenuAction({
                target,
                label: "Message Logger",
                children,
                relabel(ctx) {
                    const id = menuIdFor(ctx);
                    if (!id) return [];
                    return [
                        { label: `Open Logs For ${IdType[target]}` },
                        { label: listLabel("blacklistedIds", id, target) },
                        { label: listLabel("whitelistedIds", id, target) }
                    ];
                }
            });
            if (remover) removers.push(remover);
        }
    }

    const removers = [];

    // ---- log browser (LogsModal.tsx -> phoenix.ui.openPage) ----
    function openLogModal(initialQuery) {
        logQuery = initialQuery ?? "";
        logTab = DBMessageStatus.DELETED;
        logSortNewest = settings.sortNewest;
        logDisplayCount = settings.messagesToDisplayAtOnceInLogs;
        renderLog();
    }

    function getFilteredMessages() {
        let records = getMessagesByStatus(logTab);
        records.sort((a, b) => sortMessagesByDate(a.message.timestamp ?? "", b.message.timestamp ?? ""));
        if (!logSortNewest) records.reverse();
        const q = (logQuery ?? "").trim();
        if (q) {
            const parsed = tokenizeQuery(q);
            records = records.filter(r => {
                for (const p of parsed.filters) {
                    const match = doesMatch(p.type, p.value, r.message);
                    if (p.negate ? !match : match) { /* ok so far */ }
                    else return false;
                }
                if (parsed.rest) {
                    const content = (r.message.content ?? "").toLowerCase();
                    if (!content.includes(parsed.rest.toLowerCase())) return false;
                }
                return true;
            });
        }
        return records;
    }

    function tokenizeQuery(query) {
        const parts = query.split(/\s+/).filter(Boolean);
        const filters = [];
        const restParts = [];
        for (const part of parts) {
            const p = parseQuery(part);
            if (p) filters.push(p);
            else restParts.push(part);
        }
        return { filters, rest: restParts.join(" ") };
    }

    const validIdSearchTypes = ["server", "guild", "channel", "in", "user", "from", "message", "has", "before", "after", "around", "near", "during"];

    function parseQuery(part) {
        if (!part.startsWith("!")) return null;
        const body = part.slice(1);
        const idx = body.indexOf(":");
        if (idx === -1) return null;
        const type = body.slice(0, idx);
        const value = body.slice(idx + 1);
        if (!validIdSearchTypes.includes(type) || !value) return null;
        return { type, value, negate: false };
    }

    const linkRegex = /[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&//=]*)/;

    function doesMatch(type, value, message) {
        switch (type) {
            case "in":
            case "channel": {
                const id = message.channel_id;
                const name = channelNameFor(id);
                return id === value || name.toLowerCase().includes(value.toLowerCase());
            }
            case "message":
                return message.id === value;
            case "from":
            case "user": {
                const a = message.author ?? {};
                return a.id === value
                    || (a.username ? a.username.toLowerCase().includes(value.toLowerCase()) : false)
                    || (a.globalName ? a.globalName.toLowerCase().includes(value.toLowerCase()) : false);
            }
            case "guild":
            case "server": {
                const gid = message.guild_id ?? guildIdForChannel(message.channel_id);
                if (!gid) return false;
                const name = guildNameFor(gid);
                return gid === value || name.toLowerCase().includes(value.toLowerCase());
            }
            case "before":
                return new Date(message.timestamp) < new Date(value);
            case "after":
                return new Date(message.timestamp) > new Date(value);
            case "around":
            case "near":
            case "during":
                return Math.abs(new Date(message.timestamp).getTime() - new Date(value).getTime()) < 1000 * 60 * 60 * 24;
            case "has": {
                const attachments = message.attachments ?? [];
                const embeds = message.embeds ?? [];
                switch (value) {
                    case "attachment": return attachments.length > 0;
                    case "image": return attachments.some(a => a && a.content_type && a.content_type.startsWith("image")) || embeds.some(e => e.image || e.thumbnail);
                    case "video": return attachments.some(a => a && a.content_type && a.content_type.startsWith("video")) || embeds.some(e => e.video);
                    case "embed": return embeds.length > 0;
                    case "link": return !!(message.content && message.content.match(linkRegex));
                    default: return false;
                }
            }
            default:
                return false;
        }
    }

    function formatMessage(r) {
        const m = r.message ?? {};
        const author = authorNameFor(m);
        let line = `[${r.status}] ${author} — ${m.timestamp ?? "?"}`;
        if (m.content) line += "\n" + m.content;
        const gid = m.guild_id ?? guildIdForChannel(m.channel_id);
        line += `\nFrom #${channelNameFor(m.channel_id)}${gid ? " in " + guildNameFor(gid) : ""}`;
        if (m.editHistory && m.editHistory.length) line += `\n[edit history: ${m.editHistory.length}]`;
        if (m.attachments && m.attachments.length) line += `\n[attachments: ${m.attachments.length}]`;
        return line;
    }

    function buildLogSections() {
        const filtered = getFilteredMessages();
        const shown = filtered.slice(0, logDisplayCount);
        const sections = [];

        sections.push({
            type: "select",
            title: "Status",
            description: "Which logged messages to show.",
            value: logTab,
            options: [
                { value: DBMessageStatus.DELETED, label: "Deleted" },
                { value: DBMessageStatus.EDITED, label: "Edited" },
                { value: DBMessageStatus.GHOST_PINGED, label: "Ghost Pinged" }
            ],
            onChange(v) { logTab = v; renderLog(); }
        });

        sections.push({
            type: "field",
            title: "Filter",
            description: "e.g. !from:name, !has:image, !before:date. Free text matches message content.",
            value: logQuery,
            onInput(t) { logQuery = t; debounceRender(); }
        });

        sections.push({
            type: "switch",
            title: "Sort newest first",
            value: logSortNewest,
            onToggle(on) { logSortNewest = on; renderLog(); }
        });

        sections.push({
            type: "text",
            title: "Results",
            text: `${filtered.length} message(s) match. Showing ${shown.length}.`
        });

        sections.push({
            type: "code",
            title: "Messages",
            monospace: true,
            text: shown.length ? shown.map(formatMessage).join("\n\n") : "No messages match."
        });

        const buttons = [];
        if (logDisplayCount < filtered.length) {
            buttons.push({ label: "Load More", onPress() { logDisplayCount += settings.messagesToDisplayAtOnceInLogs; renderLog(); } });
        }
        buttons.push({ label: "Clear All", danger: true, onPress() { clearLogs(true); renderLog(); } });
        buttons.push({ label: "Export", onPress() { exportLogs(); } });
        buttons.push({ label: "Import", onPress() { importLogs(); } });
        sections.push({ type: "buttons", buttons });

        return sections;
    }

    function renderLog() {
        const sections = buildLogSections();
        try {
            if (logPage) { logPage.close(); logPage = null; }
            logPage = phoenix.ui.openPage({ title: "Message Logs", sections });
        } catch (e) { /* ignore */ }
    }

    function debounceRender() {
        const gen = ++renderGen;
        (async () => {
            await phoenix.sleep(300);
            if (gen === renderGen) renderLog();
        })();
    }

    // ---- export / import (settingsUtils.ts), clipboard + paste instead of file streams ----
    function exportLogs() {
        try {
            const records = getAllRecords();
            let json = '{\n  "messages": [\n';
            let first = true;
            for (const r of records) {
                json += (first ? "" : ",\n") + "    " + JSON.stringify(r);
                first = false;
            }
            json += "\n  ]\n}";
            phoenix.ui.copy(json);
            toast(`Successfully exported ${records.length} logs (copied to clipboard as ${EXPORT_FILENAME}).`);
        } catch (e) {
            if (phoenix.log) phoenix.log.error("Error exporting logs", e);
            toast("Error exporting logs. Check the console for more information.", true);
        }
    }

    function importLogs() {
        let pending = "";
        let page = null;
        const doImport = () => {
            try {
                const parsed = JSON.parse(pending);
                const items = Array.isArray(parsed.messages) ? parsed.messages : (Array.isArray(parsed) ? parsed : []);
                const messages = items.filter(it => it && it.id && it.channel_id && it.timestamp);
                if (messages.length === 0) { toast("No messages found in log file", true); return; }
                clearLogs(false);
                bulkAdd(messages);
                toast(`Successfully imported ${messages.length} logs`);
                if (page) { page.close(); page = null; }
            } catch (e) {
                if (phoenix.log) phoenix.log.error("Error importing logs", e);
                toast("Error importing logs. Check the console for more information.", true);
            }
        };
        page = phoenix.ui.openPage({
            title: "Import Logs",
            sections: [
                { type: "notice", title: "Paste a log file", text: "Paste the JSON from an exported log file: an object with a \"messages\" array. (No file picker here; paste instead.)" },
                { type: "field", title: "Log JSON", multiline: true, value: "", onInput(t) { pending = t; } },
                { type: "buttons", buttons: [
                    { label: "Import", primary: true, onPress: doImport },
                    { label: "Cancel", onPress() { if (page) { page.close(); page = null; } } }
                ] }
            ]
        });
    }

    // ---- wire everything ----
    function wireGateway() {
        const createSig = phoenix.gateway["messageCreate"];
        if (createSig) phoenix.on(createSig, messageCreateHandler);
        const updateSig = phoenix.gateway["messageUpdate"];
        if (updateSig) phoenix.on(updateSig, messageUpdateHandler);
        const deleteSig = phoenix.gateway["messageDelete"];
        if (deleteSig) phoenix.on(deleteSig, p => messageDeleteHandler(p, false));
        const bulkSig = phoenix.gateway["messageDeleteBulk"];
        if (bulkSig) phoenix.on(bulkSig, messageDeleteBulkHandler);
        const guildSig = phoenix.gateway["guildCreate"];
        if (guildSig) phoenix.on(guildSig, p => { try { guildNames.set(p.id, p.name); } catch (e) { /* ignore */ } });

        const readySig = phoenix.gateway["ready"];
        if (readySig) {
            phoenix.hook(readySig, {
                before(payload) {
                    try { if (payload && payload.user) myId = payload.user.id; } catch (e) { /* ignore */ }
                }
            });
        }
    }

    function setupReAdd() {
        if (!phoenix.discord || !phoenix.discord.onResponse) {
            if (phoenix.log) phoenix.log.warn("phoenix.discord.onResponse unavailable; deleted-message re-insertion is disabled.");
            return;
        }
        const remover = phoenix.discord.onResponse({ pathIncludes: "/messages" }, async (res) => {
            try {
                if (!res || res.method !== "GET") return;
                const m = res.path.match(/\/channels\/(\d+)\/messages(?:\?.*)?$/);
                if (!m) return;
                const channelId = m[1];
                const messages = res.json();
                if (!Array.isArray(messages) || messages.length === 0) return;
                const oldest = messages[messages.length - 1];
                const records = getMessagesByChannelAndAfterTimestamp(channelId, oldest.timestamp);
                if (records.length === 0) return;
                const deletedMessages = records
                    .filter(r => r.status === DBMessageStatus.DELETED || r.status === DBMessageStatus.GHOST_PINGED)
                    .map(r => r.message);
                for (const rec of messages) {
                    const record = records.find(r => r.message_id === rec.id);
                    if (record && record.message && record.message.editHistory && record.message.editHistory.length > 0) {
                        rec.editHistory = record.message.editHistory;
                    }
                }
                reAddDeletedMessages(messages, deletedMessages, true, true);
                return { body: messages };
            } catch (e) { return; }
        });
        if (remover) removers.push(remover);
    }

    function setupUi() {
        if (phoenix.ui.addHeaderButton && settings.showLogsButton) {
            const remover = phoenix.ui.addHeaderButton({
                icon: "res://ic_mana_panel_open",
                label: "Message Logs",
                onPress() { openLogModal(); }
            });
            if (remover) removers.push(remover);
        }
        setupMessageAction();
        setupMenuActions();
    }

    // ---- start / stop ----
    function start() {
        try {
            const here = phoenix.here ? phoenix.here() : null;
            if (here && here.userId) myId = here.userId;
        } catch (e) { /* ignore */ }

        wireGateway();
        setupReAdd();
        setupUi();

        if (settings.clearLogsOnRestart && !didClearLogsOnStartup) {
            didClearLogsOnStartup = true;
            clearLogs(false);
        }

        if (phoenix.onAccountSwitch) {
            phoenix.onAccountSwitch((userId) => {
                myId = userId ?? null;
                cacheSentMessages.clear();
                handledMessageIds.clear();
            });
        }
    }

    function stop() {
        for (const r of removers) { try { r(); } catch (e) { /* ignore */ } }
        removers.length = 0;
        if (logPage) { try { logPage.close(); } catch (e) { /* ignore */ } logPage = null; }
    }

    phoenix.onUnload(stop);
    start();
})();