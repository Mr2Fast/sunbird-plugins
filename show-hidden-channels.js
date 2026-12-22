// @description Shows hidden channels you don't have access to in the channel list, and shows who's connected to private voice channels.
// @version 1.0.4
// @author Mr2Fast
// @permissions gateway gateway-send discord-read
/*
 * ShowHiddenChannels port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: ShowHiddenChannels by Devs.BigDuck, Devs.AverageReactEnjoyer, Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini, EquicordDevs.Oggetto.
 *
 * What it does: shows channels you don't have access to in the channel list and
 * opens a "lock screen" page for hidden channels, so you can still learn the
 * channels exist, read their type/topic/details, and see who is connected to
 * private voice channels. Mirrors the original's three settings — which hidden
 * channels to show, the icon style, and the icon placement.
 *
 * How it works: seeds channel, guild-role, and member caches from Phoenix's local
 * store, keeps them fresh from gateway events, and draws a lock or eye
 * icon on hidden channel rows with addChannelDecoration. It drops the voice-state
 * send (op 4) for hidden voice channels it cannot connect to, and polls
 * phoenix.here() to open the lock-screen page when a hidden channel becomes the
 * current channel. Connected-user names come from voice-state payloads with a
 * discord REST /users/{id} fallback. Settings are read fresh on every use.
 *
 * Limitations (features the original does that this port cannot):
 * - Discord now reports most hidden channels as "No Access" and may not render a
 *   row for them at all. The original patched GuildChannelStore.getChannels to
 *   force hidden channels into the list; Phoenix has no equivalent, so a hidden
 *   channel only gets an icon where the client already renders a row.
 * - addChannelDecoration draws only on Desktop Phoenix for Windows and is a
 *   no-op elsewhere, so the channel-list icons may not appear on other platforms.
 * - The unread-box hiding, keybind/autocomplete/mention gating, the
 *   ",openChatWithoutConnecting:" patch, and the voice-channel join guards are
 *   webpack/React patches with no Phoenix counterpart.
 * - The lock screen is a page overlay (openPage), not the in-chat replacement the
 *   original renders.
 * - The subscription-tier cards and the paid-channel badge rely on Discord's
 *   GatedChannelStore / GuildRoleSubscriptionsStore, which Phoenix does not expose.
 * - Permission checks compute the signed-in user's effective permissions from the
 *   cached guild roles, member roles, and channel/guild overwrites. Phoenix's
 *   channel rows carry no computed `permissions` field, so nothing is read from
 *   one; when the cache lacks the data for a guild, checks are skipped rather
 *   than guessed, and a voice join is only dropped when it is certain.
 * - Guild nicknames for connected users are not resolved; names fall back to
 *   global_name/username via REST, then "Unknown user".
 * - The muted style is approximated with a dimmer icon colour; Discord's row-muted
 *   styling (CSS) cannot be ported.
 */
(() => {
    const settings = phoenix.settings.define({
        channelFilter: {
            type: "select",
            title: "Channel Filter",
            description: "Which hidden channels to show. Other hidden channels only show their name and topic if Discord didn't hide them, but in voice channels you can still see who's connected.",
            options: [
                { value: "all", label: "All hidden channels" },
                { value: "voice", label: "Only voice and stage channels" },
                { value: "voiceWithUsers", label: "Only voice and stage channels with users connected" }
            ],
            default: "all",
            onChange() { onSettingsChanged(); }
        },
        channelStyle: {
            type: "select",
            title: "Channel Style",
            description: "The style used to display hidden channels.",
            options: [
                { value: "classic", label: "Classic" },
                { value: "muted", label: "Muted" }
            ],
            default: "classic",
            onChange() { onSettingsChanged(); }
        },
        showMode: {
            type: "select",
            title: "Show Mode",
            description: "The mode used to display hidden channels.",
            options: [
                { value: "lock-icon", label: "Lock Icon replacing channel icon" },
                { value: "eye-right", label: "Eye icon on the right" },
                { value: "lock-right", label: "Lock icon on the right" }
            ],
            default: "lock-icon",
            onChange() { onSettingsChanged(); }
        },
        about: {
            type: "notice",
            title: "Limited Functionality",
            description: "Discord patched most of this plugin's functionality. Hidden channels now show up as \"No Access\" instead, and seeing things like the name, topic, or people with access is no longer possible. There is nothing we can do to fix this. However, you can still know that channels exist and see who's connected to private voice channels.",
            variant: "danger"
        }
    });

    // ---- constants ----
    // Channels Discord treats as static routes rather than real channels.
    const STATIC_ROUTE_IDS = new Set(["browse", "customize", "guide"]);
    // Permission bit numbers (PermissionStore bits).
    const VIEW_CHANNEL_BIT = 10;   // 1 << 10
    const CONNECT_BIT = 20;       // 1 << 20
    // Channel flags.
    const FLAG_OBFUSCATED = 131072;
    const FLAG_SPOILER = 2097152;
    const FLAG_REQUIRE_TAG = 16;
    // Channel types.
    const TYPE_GUILD_TEXT = 0;
    const TYPE_GUILD_ANNOUNCEMENT = 5;
    const TYPE_GUILD_VOICE = 2;
    const TYPE_GUILD_STAGE_VOICE = 6;
    const TYPE_GUILD_FORUM = 15;
    const TYPE_GUILD_MEDIA = 16;
    // Approximations of Discord's theme colours (the original fills with --channel-icon).
    const CLASSIC_ICON_COLOR = 0xFF80848E;
    const MUTED_ICON_COLOR = 0xFF72767D;
    // The original's SVG paths (viewBox 0 0 24 24), rebuilt as standalone SVG.
    const LOCK_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill-rule=\"evenodd\" d=\"M17 11V7C17 4.243 14.756 2 12 2C9.242 2 7 4.243 7 7V11C5.897 11 5 11.896 5 13V20C5 21.103 5.897 22 7 22H17C18.103 22 19 21.103 19 20V13C19 11.896 18.103 11 17 11ZM12 18C11.172 18 10.5 17.328 10.5 16.5C10.5 15.672 11.172 15 12 15C12.828 15 13.5 15.672 13.5 16.5C13.5 17.328 12.828 18 12 18ZM15 11H9V7C9 5.346 10.346 4 12 4C13.654 4 15 5.346 15 7V11Z\"/></svg>";
    const EYE_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill-rule=\"evenodd\" d=\"m19.8 22.6-4.2-4.15q-.875.275-1.762.413Q12.95 19 12 19q-3.775 0-6.725-2.087Q2.325 14.825 1 11.5q.525-1.325 1.325-2.463Q3.125 7.9 4.15 7L1.4 4.2l1.4-1.4 18.4 18.4ZM12 16q.275 0 .512-.025.238-.025.513-.1l-5.4-5.4q-.075.275-.1.513-.025.237-.025.512 0 1.875 1.312 3.188Q10.125 16 12 16Zm7.3.45-3.175-3.15q.175-.425.275-.862.1-.438.1-.938 0-1.875-1.312-3.188Q13.875 7 12 7q-.5 0-.938.1-.437.1-.862.3L7.65 4.85q1.025-.425 2.1-.638Q10.825 4 12 4q3.775 0 6.725 2.087Q21.675 8.175 23 11.5q-.575 1.475-1.512 2.738Q20.55 15.5 19.3 16.45Zm-4.625-4.6-3-3q.7-.125 1.288.112.587.238 1.012.688.425.45.613 1.038.187.587.087 1.162Z\"/></svg>";
    const CHANNEL_TYPE_NAMES = {
        0: "Text", 5: "Announcement", 15: "Forum", 16: "Media", 2: "Voice", 6: "Stage"
    };
    const FORUM_LAYOUT_NAMES = { 0: "Not set", 1: "List", 2: "Gallery" };
    const FORUM_SORT_ORDER_NAMES = { 0: "Latest activity", 1: "Creation date" };
    const VIDEO_QUALITY_NAMES = { 1: "Auto", 2: "720p" };

    // ---- state ----
    const channels = new Map();        // channelId -> channel object
    const guildCache = new Map();      // guildId -> { ownerId, rolePerms, rolePositions, overwrites }
    const myRolesByGuild = new Map();  // guildId -> string[] of my role ids
    const voiceUsers = new Map();      // channelId -> Map<userId, true>
    const userChannel = new Map();     // userId -> channelId
    const userNames = new Map();       // userId -> resolved name
    const decoratedIds = new Set();    // channel ids currently carrying a decoration
    let myUserId = null;
    let myVoiceChannelId = null;
    let lockScreenChannelId = null;
    let lockScreenHandle = null;
    let decorationRemover = null;
    let unloaded = false;

    // ---- helpers ----
    function resolveChannel(target) {
        if (target == null) return null;
        if (typeof target === "string") return channels.get(target) || null;
        if (typeof target === "object" && "channelId" in target) {
            const id = target.channelId;
            return id == null ? null : (channels.get(id) || null);
        }
        return target;
    }

    function hasFlag(channel, flag) {
        return !!channel && typeof channel.flags === "number" && (channel.flags & flag) !== 0;
    }

    // Computes the signed-in user's effective permissions on a channel the way
    // Discord's PermissionStore does: @everyone role, then each of the user's
    // roles, then guild overwrites, then channel overwrites. Returns true, false,
    // or null when the cache lacks the guild or member data to decide.
    function can(channel, bit) {
        if (!channel) return false;
        if (!channel.guild_id) return false;
        const guild = guildCache.get(channel.guild_id);
        if (!guild) return null;
        const myRoles = myRolesByGuild.get(channel.guild_id);
        if (myRoles == null) return null;
        if (myUserId != null && guild.ownerId === myUserId) return true;
        let perms = 0n;
        const everyone = guild.rolePerms.get(channel.guild_id);
        if (everyone != null) perms |= everyone;
        for (const roleId of myRoles) {
            const rolePerms = guild.rolePerms.get(roleId);
            if (rolePerms != null) perms |= rolePerms;
        }
        perms = applyOverwrites(guild.overwrites, perms, channel.guild_id, guild.rolePositions, myRoles, myUserId);
        perms = applyOverwrites(channel.permission_overwrites, perms, channel.guild_id, guild.rolePositions, myRoles, myUserId);
        return (perms & (1n << BigInt(bit))) !== 0n;
    }

    // Applies one overwrite list in Discord's order: @everyone, then roles by
    // position, then the member. allow adds bits, deny removes them.
    function applyOverwrites(overwrites, perms, guildId, rolePositions, myRoles, myUserId) {
        if (!Array.isArray(overwrites) || overwrites.length === 0) return perms;
        const rank = (ow) => {
            if (ow.type === 0) return ow.id === guildId ? 0 : 1 + (rolePositions.get(ow.id) || 0);
            return 2;
        };
        const ordered = overwrites.slice().sort((a, b) => rank(a) - rank(b));
        for (const ow of ordered) {
            let matches = false;
            if (ow.type === 0) matches = ow.id === guildId || myRoles.indexOf(ow.id) !== -1;
            else if (ow.type === 1) matches = myUserId != null && ow.id === myUserId;
            if (!matches) continue;
            const allow = BigInt(String(ow.allow != null ? ow.allow : "0"));
            const deny = BigInt(String(ow.deny != null ? ow.deny : "0"));
            perms = (perms & ~deny) | allow;
        }
        return perms;
    }

    // Records a guild from a cache row ({properties, roles}) or a gateway guild
    // object, for the permission computation above.
    function noteGuild(g) {
        try {
            const props = g && g.properties ? g.properties : g;
            if (!props || !props.id) return;
            const id = String(props.id);
            const roles = Array.isArray(g.roles) ? g.roles : [];
            const rolePerms = new Map();
            const rolePositions = new Map();
            for (const role of roles) {
                if (!role || !role.id) continue;
                rolePerms.set(String(role.id), BigInt(String(role.permissions != null ? role.permissions : "0")));
                rolePositions.set(String(role.id), typeof role.position === "number" ? role.position : 0);
            }
            const existing = guildCache.get(id) || {};
            guildCache.set(id, {
                ownerId: props.owner_id != null ? String(props.owner_id) : existing.ownerId || null,
                rolePerms: rolePerms,
                rolePositions: rolePositions,
                overwrites: props.permission_overwrites || existing.overwrites || null
            });
        } catch (e) {}
    }

    function isPrivate(channel) {
        return !!channel && (channel.type === 1 || channel.type === 3);
    }
    function isGuildVocal(channel) {
        return !!channel && (channel.type === TYPE_GUILD_VOICE || channel.type === TYPE_GUILD_STAGE_VOICE);
    }
    function isForumLike(channel) {
        return !!channel && (channel.type === TYPE_GUILD_FORUM || channel.type === TYPE_GUILD_MEDIA);
    }
    function hasThreads(channel) {
        if (!channel) return false;
        return channel.type === TYPE_GUILD_TEXT || channel.type === TYPE_GUILD_ANNOUNCEMENT || isForumLike(channel);
    }

    // The original's isHiddenChannel. checkConnect adds the voice connect guard.
    // can() returns null when the cache cannot decide, and unknown is never
    // treated as hidden, so a voice join is only dropped when it is certain.
    function isHiddenChannel(target, checkConnect) {
        try {
            const channel = resolveChannel(target);
            if (!channel || isPrivate(channel) || STATIC_ROUTE_IDS.has(channel.id)) return false;
            const view = can(channel, VIEW_CHANNEL_BIT);
            if (view === false) return true;
            if (view == null) return false;
            return !!checkConnect && isGuildVocal(channel) && can(channel, CONNECT_BIT) === false;
        } catch (e) {
            return false;
        }
    }

    function hasConnectedUsers(channel) {
        const users = voiceUsers.get(channel.id);
        return users != null && users.size > 0;
    }

    function matchesChannelFilter(channel) {
        switch (settings.channelFilter) {
            case "voice": return isGuildVocal(channel);
            case "voiceWithUsers": return isGuildVocal(channel) && hasConnectedUsers(channel);
            default: return true;
        }
    }

    function shouldShowLockScreen(channel) {
        try {
            if (!channel) return false;
            if (myVoiceChannelId != null && channel.id === myVoiceChannelId) return false;
            return isHiddenChannel(channel, true);
        } catch (e) {
            return false;
        }
    }

    // ---- channel-list decorations ----
    function renderDecoration(ctx) {
        try {
            const channel = channels.get(ctx.channelId);
            if (!channel) { decoratedIds.delete(ctx.channelId); return null; }
            if (isPrivate(channel) || STATIC_ROUTE_IDS.has(channel.id)) { decoratedIds.delete(ctx.channelId); return null; }
            if (!isHiddenChannel(channel, false)) { decoratedIds.delete(ctx.channelId); return null; }
            if (!matchesChannelFilter(channel)) { decoratedIds.delete(ctx.channelId); return null; }
            decoratedIds.add(ctx.channelId);
            const muted = settings.channelStyle === "muted";
            const color = muted ? MUTED_ICON_COLOR : CLASSIC_ICON_COLOR;
            const svg = settings.showMode === "eye-right" ? EYE_SVG : LOCK_SVG;
            return { icons: [{ svg, color }] };
        } catch (e) {
            return null;
        }
    }

    function armDecoration() {
        if (decorationRemover) {
            try { decorationRemover(); } catch (e) {}
            decorationRemover = null;
        }
        if (!phoenix.ui || !phoenix.ui.addChannelDecoration) return;
        const side = settings.showMode === "lock-icon" ? "leading" : "end";
        try {
            decorationRemover = phoenix.ui.addChannelDecoration({ side, render: renderDecoration });
        } catch (e) {
            decorationRemover = null;
        }
    }

    function updateDecorationsForChannel(channelId) {
        if (!channelId || !decorationRemover || !decorationRemover.update) return;
        try { decorationRemover.update(channelId); } catch (e) {}
    }

    function onSettingsChanged() {
        // The original marks every setting restartNeeded; ask for a restart and
        // also refresh the live decorations so the change applies immediately.
        try { phoenix.settings.requestRestart(); } catch (e) {}
        armDecoration();
        for (const id of decoratedIds) updateDecorationsForChannel(id);
    }

    // ---- lock screen ----
    function channelTypeName(channel) {
        const name = CHANNEL_TYPE_NAMES[channel.type];
        return name || "Unknown";
    }

    function getCategoryName(channel) {
        try {
            if (channel.parent_id == null) return "None";
            const category = channels.get(channel.parent_id);
            if (category == null || hasFlag(category, FLAG_OBFUSCATED)) return "Hidden Category Name";
            return category.name;
        } catch (e) {
            return "None";
        }
    }

    function snowflakeTime(id) {
        try {
            const ms = BigInt(id) >> 22n;
            return Number(ms) + 1420070400000;
        } catch (e) {
            return null;
        }
    }

    function formatDate(date) {
        try {
            return date.toLocaleDateString(undefined, { dateStyle: "long" });
        } catch (e) {
            try { return date.toLocaleDateString(); } catch (e2) { return date.toISOString().slice(0, 10); }
        }
    }

    function formatDurationVerbose(value, unit) {
        try {
            const factors = { seconds: 1, minutes: 60, hours: 3600, days: 86400, weeks: 604800 };
            const totalSeconds = value * (factors[unit] || 1);
            const units = [["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
            const parts = [];
            let remaining = totalSeconds;
            for (const [name, size] of units) {
                const count = Math.floor(remaining / size);
                if (count > 0) {
                    parts.push(count + " " + name + (count > 1 ? "s" : ""));
                    remaining -= count * size;
                }
            }
            return parts.length ? parts.join(" ") : "0 " + unit;
        } catch (e) {
            return String(value) + " " + unit;
        }
    }

    function formatSlowmode(seconds) {
        if (!seconds) return "Off";
        return formatDurationVerbose(seconds, "seconds");
    }

    function getChannelTags(channel) {
        const tags = [];
        if (channel.nsfw) tags.push("Age-restricted");
        if (hasFlag(channel, FLAG_SPOILER)) tags.push("Spoiler");
        if (hasFlag(channel, FLAG_REQUIRE_TAG)) tags.push("Posts require a tag");
        return tags;
    }

    function buildDetailsText(channel) {
        const lines = [];
        lines.push("Category: " + getCategoryName(channel));
        const createdAtMs = snowflakeTime(channel.id);
        if (createdAtMs != null) lines.push("Created: " + formatDate(new Date(createdAtMs)));

        if (hasFlag(channel, FLAG_OBFUSCATED)) return lines.join("\n");

        if (channel.type !== TYPE_GUILD_ANNOUNCEMENT) {
            const slowmodeLabel = isForumLike(channel) ? "Post slowmode" : "Slowmode";
            lines.push(slowmodeLabel + ": " + formatSlowmode(channel.rateLimitPerUser));
        }
        if (isForumLike(channel)) {
            lines.push("Slowmode in posts: " + formatSlowmode(channel.default_thread_rate_limit_per_user));
        }
        if (hasThreads(channel)) {
            const threadName = isForumLike(channel) ? "post" : "thread";
            const autoArchiveMinutes = channel.default_auto_archive_duration != null ? channel.default_auto_archive_duration : 4320;
            lines.push("Hides inactive " + threadName + "s after " + formatDurationVerbose(autoArchiveMinutes, "minutes"));
        }
        if (channel.type === TYPE_GUILD_FORUM) {
            const layout = channel.default_forum_layout != null ? channel.default_forum_layout : 0;
            lines.push("Default layout: " + (FORUM_LAYOUT_NAMES[layout] || "Not set"));
        }
        if (isForumLike(channel)) {
            const order = channel.default_sort_order != null ? channel.default_sort_order : 0;
            lines.push("Default sort order: " + (FORUM_SORT_ORDER_NAMES[order] || "Latest activity"));
        }
        if (isGuildVocal(channel)) {
            const storedBitrate = typeof channel.bitrate === "number" ? channel.bitrate : 0;
            const bitrate = channel.type === TYPE_GUILD_STAGE_VOICE ? Math.min(storedBitrate, 64000) : storedBitrate;
            lines.push("Bitrate: " + Math.round(bitrate / 1000) + " kbps");
            const userLimit = channel.user_limit > 0 ? channel.user_limit + " users" : "Unlimited";
            lines.push("User limit: " + userLimit);
            const quality = channel.video_quality_mode != null ? channel.video_quality_mode : 1;
            lines.push("Video quality: " + (VIDEO_QUALITY_NAMES[quality] || "Auto"));
            if (channel.type === TYPE_GUILD_VOICE && channel.rtc_region !== undefined) {
                lines.push("Region: " + (channel.rtc_region != null ? channel.rtc_region : "Automatic"));
            }
        }
        return lines.join("\n");
    }

    function connectedUserNames(channel) {
        const users = voiceUsers.get(channel.id);
        const names = [];
        if (!users) return names;
        for (const userId of users.keys()) {
            names.push(userNames.get(userId) || "Unknown user");
        }
        return names;
    }

    function buildLockScreenSections(channel) {
        const sections = [];
        const isHidden = can(channel, VIEW_CHANNEL_BIT) === false;
        const isObfuscated = hasFlag(channel, FLAG_OBFUSCATED);
        const typeName = channelTypeName(channel).toLowerCase();

        let title;
        let description;
        if (isObfuscated) {
            title = (isHidden ? "Hidden" : "Locked") + " " + typeName + " channel";
            description = "You don't have access, so Discord hides its name and contents.";
            if (!isHidden) description = "You don't have permission to connect to this channel.";
        } else {
            title = channel.name;
            description = isHidden
                ? "You don't have access to this " + typeName + " channel."
                : "You don't have permission to connect to this " + typeName + " channel.";
        }

        sections.push({ type: "text", text: description });

        if (!isObfuscated && channel.topic) {
            sections.push({ type: "text", title: "Topic", text: channel.topic });
        }

        const tags = getChannelTags(channel);
        if (!isObfuscated && tags.length) {
            sections.push({ type: "text", title: "Tags", text: tags.join(", ") });
        }

        if (isGuildVocal(channel)) {
            const users = connectedUserNames(channel);
            if (users.length === 0) {
                sections.push({ type: "text", title: "Connected", text: "Nobody is connected right now." });
            } else {
                sections.push({ type: "text", title: "Connected - " + users.length, text: users.join("\n") });
            }
        }

        sections.push({ type: "text", title: "Details", text: buildDetailsText(channel) });

        return { title, sections };
    }

    function debugLog(text) {
        try { if (phoenix.log && phoenix.log.info) phoenix.log.info(text); } catch (e) {}
    }

    function closeLockScreen() {
        if (lockScreenHandle) {
            debugLog("lock-close ch=" + String(lockScreenChannelId));
            try { lockScreenHandle.close(); } catch (e) {}
            lockScreenHandle = null;
        }
    }

    function renderLockScreen() {
        const channel = lockScreenChannelId != null ? channels.get(lockScreenChannelId) : null;
        if (!channel) { closeLockScreen(); return; }
        closeLockScreen();
        try {
            const built = buildLockScreenSections(channel);
            lockScreenHandle = phoenix.ui.openPage({ title: built.title, sections: built.sections });
            debugLog("lock-open ch=" + String(lockScreenChannelId) + " title=" + built.title);
        } catch (e) {
            lockScreenHandle = null;
        }
    }

    function syncLockScreen(channelId) {
        const channel = channelId != null ? channels.get(channelId) : null;
        if (channel && shouldShowLockScreen(channel)) {
            if (lockScreenChannelId !== channelId || !lockScreenHandle) {
                lockScreenChannelId = channelId;
                renderLockScreen();
            }
        } else if (lockScreenChannelId != null) {
            lockScreenChannelId = null;
            closeLockScreen();
        }
    }

    function maybeRerenderLockScreen(channelId) {
        if (lockScreenChannelId == null) return;
        if (channelId != null && channelId !== lockScreenChannelId) return;
        const channel = channels.get(lockScreenChannelId);
        if (channel && shouldShowLockScreen(channel)) renderLockScreen();
    }

    // ---- gateway observation ----
    function extractChannels(payload) {
        if (!payload || typeof payload !== "object") return null;
        if (payload.channel && typeof payload.channel === "object") return [payload.channel];
        if (Array.isArray(payload.channels)) return payload.channels;
        if (typeof payload.name === "string" && typeof payload.type === "number") return [payload];
        return null;
    }

    function storeChannel(channel) {
        if (!channel || !channel.id) return;
        channels.set(channel.id, channel);
        updateDecorationsForChannel(channel.id);
        if (channel.id === lockScreenChannelId) maybeRerenderLockScreen(channel.id);
    }

    function onChannelEvent(payload) {
        try {
            const list = extractChannels(payload);
            if (!list) return;
            for (const channel of list) storeChannel(channel);
        } catch (e) {}
    }

    function extractUserId(payload) {
        if (!payload || typeof payload !== "object") return null;
        if (payload.user && payload.user.id) return payload.user.id;
        if (payload.user_id) return payload.user_id;
        if (payload.member && payload.member.user && payload.member.user.id) return payload.member.user.id;
        return null;
    }

    function onVoiceState(payload) {
        try {
            const userId = extractUserId(payload);
            const channelId = payload.channel_id === undefined ? null : payload.channel_id;
            if (!userId) return;

            const prev = userChannel.get(userId) || null;
            if (prev != null && prev !== channelId) {
                const set = voiceUsers.get(prev);
                if (set) {
                    set.delete(userId);
                    if (set.size === 0) voiceUsers.delete(prev);
                }
            }
            if (channelId != null) {
                userChannel.set(userId, channelId);
                let set = voiceUsers.get(channelId);
                if (!set) { set = new Map(); voiceUsers.set(channelId, set); }
                set.set(userId, true);
            } else {
                userChannel.delete(userId);
            }

            if (userId === myUserId) myVoiceChannelId = channelId;

            // Resolve this user's name for the connected-users list.
            resolveUserName(userId, payload);

            updateDecorationsForChannel(channelId);
            updateDecorationsForChannel(prev);
            maybeRerenderLockScreen(channelId);
            maybeRerenderLockScreen(prev);
        } catch (e) {}
    }

    function resolveUserName(userId, payload) {
        if (userNames.has(userId)) return;
        // Prefer a guild nickname carried on the voice-state payload.
        try {
            const nick = payload && payload.member && payload.member.nick;
            if (typeof nick === "string" && nick) {
                userNames.set(userId, nick);
                return;
            }
        } catch (e) {}
        // Fall back to REST /users/{id} for global_name/username.
        (async () => {
            try {
                const response = await phoenix.discord.get("/users/" + userId);
                const user = response.json();
                const name = (user && (user.global_name || user.username)) || "Unknown user";
                userNames.set(userId, name);
                if (lockScreenChannelId != null) {
                    const channel = channels.get(lockScreenChannelId);
                    const users = voiceUsers.get(lockScreenChannelId);
                    if (channel && users && users.has(userId)) renderLockScreen();
                }
            } catch (e) {
                userNames.set(userId, "Unknown user");
            }
        })();
    }

    // ---- voice-state send guard (op 4) ----
    function onVoiceStateSend(payload) {
        try {
            const channelId = payload && payload.channel_id;
            const channel = channelId != null ? channels.get(channelId) : null;
            if (channel && isGuildVocal(channel) && isHiddenChannel(channel, true)) {
                // A hidden voice channel we cannot connect to: drop the join so the
                // client stays out and the lock screen is shown instead.
                return false;
            }
        } catch (e) {}
        // Pass through unchanged.
    }

    // ---- wiring ----
    function wireGateway() {
        const channelEvents = ["channelCreate", "channelUpdate"];
        for (const name of channelEvents) {
            const sig = phoenix.gateway[name];
            if (!sig) continue;
            try { phoenix.on(sig, onChannelEvent); } catch (e) {}
        }
        for (const name of ["guildCreate", "guildUpdate"]) {
            const sig = phoenix.gateway[name];
            if (!sig) continue;
            try {
                phoenix.on(sig, (payload) => { noteGuild(payload); });
            } catch (e) {}
        }
        const channelDelete = phoenix.gateway["channelDelete"];
        if (channelDelete) {
            try {
                phoenix.on(channelDelete, (payload) => {
                    try {
                        const list = extractChannels(payload);
                        if (list) for (const channel of list) channels.delete(channel.id);
                    } catch (e) {}
                });
            } catch (e) {}
        }
        const voiceState = phoenix.gateway["voiceStateUpdate"];
        if (voiceState) {
            try { phoenix.on(voiceState, onVoiceState); } catch (e) {}
        }
        try {
            if (phoenix.gateway.onSend) phoenix.gateway.onSend(4, onVoiceStateSend);
        } catch (e) {}
    }

    function seedCache() {
        (async () => {
            try {
                const rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM channels");
                if (Array.isArray(rows)) {
                    for (const row of rows) {
                        try {
                            const channel = JSON.parse(row.v);
                            if (channel && channel.id) channels.set(channel.id, channel);
                        } catch (e) {}
                    }
                }
            } catch (e) {}
            try {
                const rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM guilds");
                if (Array.isArray(rows)) {
                    for (const row of rows) {
                        try {
                            noteGuild(JSON.parse(row.v));
                        } catch (e) {}
                    }
                }
            } catch (e) {}
        })();
    }

    // Caches the signed-in user's role ids per guild, so can() can decide
    // without a REST call. The members key is "<guildId>:<userId>", zero padded.
    function seedMyRoles() {
        if (!myUserId) return;
        (async () => {
            try {
                const rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM members WHERE k LIKE ?", "%:" + myUserId.padStart(20, "0"));
                if (!Array.isArray(rows)) return;
                for (const row of rows) {
                    try {
                        const member = JSON.parse(row.v);
                        if (!member || member.user_id !== myUserId) continue;
                        const guildId = String(row.k).split(":")[0].replace(/^0+/, "");
                        myRolesByGuild.set(guildId, Array.isArray(member.roles) ? member.roles.map(String) : []);
                    } catch (e) {}
                }
            } catch (e) {}
        })();
    }

    function pollHere() {
        (async () => {
            let lastKey = "";
            while (!unloaded) {
                try {
                    const here = phoenix.here ? phoenix.here() : null;
                    if (here && here.userId && !myUserId) {
                        myUserId = here.userId;
                        seedMyRoles();
                    }
                    const channelId = here ? here.channelId : null;
                    const ch = channelId != null ? channels.get(channelId) : null;
                    const guild = ch && ch.guild_id ? guildCache.get(ch.guild_id) : null;
                    const view = ch ? String(can(ch, VIEW_CHANNEL_BIT)) : "nocache";
                    const connect = ch ? String(can(ch, CONNECT_BIT)) : "n/a";
                    const hidden = ch ? String(isHiddenChannel(ch, false)) : "n/a";
                    const key = String(channelId) + "|" + view + "|" + String(!!guild) +
                        "|" + String(ch ? myRolesByGuild.has(ch.guild_id) : false) + "|" + hidden;
                    if (key !== lastKey) {
                        lastKey = key;
                        if (ch) {
                            debugLog("here ch=" + String(channelId) + " name=" + String(ch.name) +
                                " type=" + String(ch.type) + " view=" + view + " connect=" + connect +
                                " hidden=" + hidden + " hasGuild=" + String(!!guild) +
                                " hasMyRoles=" + String(myRolesByGuild.has(ch.guild_id)) +
                                " owner=" + String(!!(guild && myUserId != null && guild.ownerId === myUserId)));
                        } else {
                            debugLog("here ch=" + String(channelId) + " NOT-CACHED");
                        }
                    }
                    syncLockScreen(channelId);
                } catch (e) {}
                try { await phoenix.sleep(1000); } catch (e) { break; }
            }
        })();
    }

    armDecoration();
    wireGateway();
    seedCache();
    pollHere();

    phoenix.onUnload(() => {
        unloaded = true;
        closeLockScreen();
        if (decorationRemover) {
            try { decorationRemover(); } catch (e) {}
            decorationRemover = null;
        }
    });
})();