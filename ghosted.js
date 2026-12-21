// @description A cute ghost will appear if you don't answer their DMs.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway discord-read
/*
 * Ghosted port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: Ghosted by vei, sadan, justjxke and iamme (Vencord/Equicord,
 * 2025). The source carries no version number, so none is claimed here.
 *
 * What it does: watches every DM channel. When the last message is from the
 * other person (you haven't answered), that DM gets ghosted: a ghost icon
 * appears next to it - orange when their last message contains a "?" - a
 * ghost counter appears in the server list, and opening the counter lists
 * every ghosted channel with its name and last-message date, each with a
 * Clear button, plus Clear All. Right-clicking a DM channel or its user
 * offers "unghost", which stops tracking it; a newer message from the other
 * person re-ghosts it. Replying clears the tracking entirely.
 *
 * How it works: the original Boo.tsx state machine is kept intact. Gateway
 * hooks (messageCreate/messageUpdate/messageDelete) keep the last message of
 * every DM channel; ready plus discord-read seed the history at startup
 * (GET /channels/<id>/messages?limit=1) and register DM channels from the
 * READY private_channels list (falling back to the Phoenix channel cache).
 * The same rules apply: exempted channel IDs, ignore group DMs, ignore bots,
 * max inactive time, manual clears that re-ghost on a newer message.
 * Rendering: the per-DM icon uses phoenix.ui.addChannelDecoration (the
 * original IconGhost svg, colored orange for questions), the counter uses
 * phoenix.ui.addServerListButton, the ghosted-users view uses
 * phoenix.ui.openPage, and unghost / Copy ID use phoenix.ui.addMenuAction.
 * A 60s sweep drops channels that age past the inactive limit, the way the
 * original's React re-renders do. State persists in phoenix.storage.
 *
 * Limitations:
 * - No DOM/React. styles.css hover opacity, the modal's avatars and entry
 *   styling have no counterpart; the ghosted-users view shows names and
 *   last-message dates only, and tapping an entry to open that DM has no
 *   documented Phoenix action, so entries carry Clear buttons only.
 * - The counter is a server-list button under Home whose label is a ghost
 *   glyph plus the count; the original's icon, hover tooltip ("No Ghosted
 *   Users" / names / "N Ghosted Users") and its position above the server
 *   list do not map.
 * - addChannelDecoration draws on Desktop Phoenix on Windows; on other
 *   builds the per-DM icon may not appear (counter, view and menus still
 *   work). addMenuAction and the counter button are desktop-only.
 * - The user-menu unghost needs a known user-to-DM mapping (from READY
 *   recipients or message authors); for users it has never seen, the row
 *   stays hidden.
 * - Adds a "Copy ID" menu action on DM channels so the exemptedChannels
 *   setting can be filled; the original assumes Discord's own menu provides
 *   it.
 * - The ghosted set and manual clears persist across restarts; the original
 *   keeps them in memory only.
 */
(() => {
    "use strict";

    const DM = 1;
    const GROUP_DM = 3;

    // The original IconGhost.tsx shape. Phoenix fills the source's shape with
    // the icon color, so one svg covers both the plain and the question ghost.
    const GHOST_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1.5em" height="1.5em" viewBox="0 0 24 24"><path d="M12 4a7 7 0 0 0-7 7v8.62a.4.4 0 0 0 .594.35l.943-.523a4 4 0 0 1 3.927.023l.544.311a2 2 0 0 0 1.984 0l.544-.31a4 4 0 0 1 3.927-.024l.943.523a.4.4 0 0 0 .594-.35V11a7 7 0 0 0-7-7m-9 7a9 9 0 0 1 18 0v8.62c0 1.83-1.966 2.987-3.565 2.099l-.943-.524a2 2 0 0 0-1.964.012l-.543.31a4 4 0 0 1-3.97 0l-.543-.31a2 2 0 0 0-1.964-.012l-.942.524C4.966 22.607 3 21.45 3 19.62zm7.5-.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0M15 12a1.5 1.5 0 1 0 0-3a1.5 1.5 0 0 0 0 3"/></svg>';
    const QUESTION_COLOR = 0xFFFF8000; // #ff8000, as in the original.

    const settings = phoenix.settings.define({
        showIndicator: {
            type: "switch",
            title: "Show the ghost counter",
            description: "Show the ghost counter at the top of the server list.",
            default: true,
            onChange() { updateCounterButton(); }
        },
        showDmIcons: {
            type: "switch",
            title: "Show ghost icons next to individual DMs",
            description: "Show ghost icons next to individual DMs.",
            default: true,
            onChange() { refreshChannels(); }
        },
        ignoreGroupDms: {
            type: "switch",
            title: "Ignore group DMs",
            description: "Exclude all group dms from ghosting.",
            default: false,
            onChange() { evaluateAll(); refreshChannels(); updateCounterButton(); }
        },
        exemptedChannels: {
            type: "text",
            title: "Exempted channels",
            description: "Comma-separated list of channel IDs to exempt from ghosting (right-click a DM channel to copy its ID).",
            default: "",
            onChange() { evaluateAll(); refreshChannels(); updateCounterButton(); }
        },
        ignoreBots: {
            type: "switch",
            title: "Ignore bots",
            description: "Ignore DMs from bots.",
            default: true,
            onChange() { evaluateAll(); refreshChannels(); updateCounterButton(); }
        },
        maxInactiveTimeMs: {
            type: "select",
            title: "Only ghost DMs active within this timeframe",
            description: "DMs whose last message is older than the chosen limit are not ghosted.",
            options: [
                { value: "0", label: "No limit" },
                { value: "3600000", label: "1 hour" },
                { value: "86400000", label: "1 day" },
                { value: "604800000", label: "1 week" },
                { value: "2592000000", label: "1 month" }
            ],
            default: "0",
            onChange() { evaluateAll(); refreshChannels(); updateCounterButton(); }
        }
    });

    // ---- state, mirroring Boo.tsx ----
    let meId = null;
    const dmChannels = new Map();      // channelId -> { group, name, recipients }
    const users = new Map();           // userId -> { username, bot }
    const userToChannels = new Map();  // userId -> channelId[]
    const lastMessages = new Map();    // channelId -> last known message
    const countedChannels = new Set(); // ghosted channels
    const clearedChannels = new Map(); // channelId -> message id at time of clear

    let iconRemover = null;
    let counterRemover = null;
    let ghostedViewHandle = null;
    let running = true;

    function persist() {
        try {
            phoenix.storage.set("ghosted", {
                counted: Array.from(countedChannels),
                cleared: Array.from(clearedChannels.entries())
            });
        } catch (e) {}
    }

    function restore() {
        try {
            const data = phoenix.storage.get("ghosted");
            if (!data || typeof data !== "object") return;
            if (Array.isArray(data.counted)) {
                for (const id of data.counted) {
                    if (typeof id === "string") countedChannels.add(id);
                }
            }
            if (Array.isArray(data.cleared)) {
                for (const entry of data.cleared) {
                    if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
                        clearedChannels.set(entry[0], entry[1]);
                    }
                }
            }
        } catch (e) {}
    }
    restore();

    function linkUser(userId, channelId) {
        if (!userId || !channelId) return;
        let list = userToChannels.get(userId);
        if (!list) {
            list = [];
            userToChannels.set(userId, list);
        }
        if (list.indexOf(channelId) === -1) list.push(channelId);
    }

    function registerChannel(channel) {
        if (!channel || typeof channel.id !== "string") return;
        const type = typeof channel.type === "number" ? channel.type : -1;
        if (type !== DM && type !== GROUP_DM) return;
        const recipients = Array.isArray(channel.recipients) ? channel.recipients : [];
        const ids = [];
        for (const user of recipients) {
            if (user && typeof user.id === "string") {
                users.set(user.id, { username: user.username || null, bot: !!user.bot });
                ids.push(user.id);
            }
        }
        dmChannels.set(channel.id, {
            group: type === GROUP_DM,
            name: typeof channel.name === "string" ? channel.name : null,
            recipients: ids
        });
        for (const userId of ids) linkUser(userId, channel.id);
    }

    // Same naming rules as GhostedUsersModal.getChannelDisplayName.
    function getChannelDisplayName(channelId) {
        const channel = dmChannels.get(channelId);
        if (!channel) return "Unknown";
        if (channel.group) return channel.name || "Unnamed Group";
        const userId = channel.recipients[0] || "";
        const user = users.get(userId);
        return (user && user.username) || "Unknown User";
    }

    // Same date format as the original modal: MM/DD/YY.
    function formatMessageDate(timestamp) {
        const date = new Date(timestamp);
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        const year = String(date.getFullYear()).slice(-2);
        return month + "/" + day + "/" + year;
    }

    function getMaxInactiveMs() {
        const value = Number(settings.maxInactiveTimeMs);
        return Number.isFinite(value) && value > 0 ? value : 0;
    }

    function isChannelExempted(channelId) {
        const list = String(settings.exemptedChannels || "")
            .split(",")
            .map(id => id.trim())
            .filter(id => id.length > 0);
        if (list.indexOf(channelId) !== -1) return true;
        if (settings.ignoreGroupDms) {
            const channel = dmChannels.get(channelId);
            if (channel && channel.group) return true;
        }
        return false;
    }

    function isInactive(lastMessage) {
        const limit = getMaxInactiveMs();
        if (!limit) return false;
        const time = Date.parse(lastMessage.timestamp || "");
        if (!Number.isFinite(time)) return false;
        return Date.now() - time > limit;
    }

    // The ghosting rule from Boo.tsx. Returns whether the channel's state
    // changed so callers know when to redraw and persist.
    function evaluateChannel(channelId) {
        if (!meId) return false;
        const lastMessage = lastMessages.get(channelId);
        if (!lastMessage) return false;

        const authorId = lastMessage.author && lastMessage.author.id;
        const lastIsCurrentUser = !!authorId && authorId === meId;
        let changed = false;

        // Manually cleared: stay cleared while the same message is still the
        // last one; a newer message from the other person re-ghosts it.
        if (clearedChannels.has(channelId) && !lastIsCurrentUser) {
            if (clearedChannels.get(channelId) === lastMessage.id) return false;
            clearedChannels.delete(channelId);
            changed = true;
        }

        // The current user answered: stop tracking entirely.
        if (lastIsCurrentUser) {
            if (countedChannels.delete(channelId)) changed = true;
            if (clearedChannels.delete(channelId)) changed = true;
            return changed;
        }

        // Exempted, bot (when ignored) or aged out: stop tracking.
        if (isChannelExempted(channelId) || (settings.ignoreBots && !!(lastMessage.author && lastMessage.author.bot)) || isInactive(lastMessage)) {
            if (countedChannels.delete(channelId)) changed = true;
            return changed;
        }

        // Manually cleared: do not re-add.
        if (clearedChannels.has(channelId)) return changed;

        if (!countedChannels.has(channelId)) {
            countedChannels.add(channelId);
            changed = true;
        }
        return changed;
    }

    function evaluateAll() {
        let any = false;
        for (const channelId of Array.from(dmChannels.keys())) {
            if (evaluateChannel(channelId)) any = true;
        }
        return any;
    }

    function applyChange(channelId) {
        refreshChannel(channelId);
        updateCounterButton();
        persist();
    }

    function refreshChannel(channelId) {
        try {
            if (iconRemover && iconRemover.update) iconRemover.update(channelId);
        } catch (e) {}
    }

    function refreshChannels() {
        for (const channelId of Array.from(dmChannels.keys())) refreshChannel(channelId);
        updateCounterButton();
    }

    // ---- rendering ----

    function renderGhost(channelId) {
        if (!channelId || !settings.showDmIcons) return null;
        if (!countedChannels.has(channelId)) return null;
        const last = lastMessages.get(channelId);
        if (!last) return null;
        const authorId = last.author && last.author.id;
        const content = typeof last.content === "string" ? last.content : "";
        const question = !!authorId && authorId !== meId && content.indexOf("?") !== -1;
        const icon = question ? { svg: GHOST_SVG, color: QUESTION_COLOR } : { svg: GHOST_SVG };
        return { icons: [icon] };
    }

    function createCounter() {
        try {
            counterRemover = phoenix.ui.addServerListButton({
                label: "\u{1F47B} " + countedChannels.size,
                onPress() { openGhostedView(); }
            });
        } catch (e) {}
    }

    function updateCounterButton() {
        if (!phoenix.ui || !phoenix.ui.addServerListButton) return;
        const show = settings.showIndicator && countedChannels.size > 0;
        if (counterRemover) {
            if (!show) {
                try { counterRemover(); } catch (e) {}
                counterRemover = null;
                return;
            }
            const label = "\u{1F47B} " + countedChannels.size;
            if (counterRemover.update) {
                try { counterRemover.update({ label }); } catch (e) {}
            } else {
                try { counterRemover(); } catch (e) {}
                counterRemover = null;
                createCounter();
            }
            return;
        }
        if (show) createCounter();
    }

    function clearChannelFromGhost(channelId) {
        if (!countedChannels.delete(channelId)) return;
        // Remember the message id at the time of the clear, so the channel
        // stays unghosted until the other person sends a newer message.
        const lastMessage = lastMessages.get(channelId);
        if (lastMessage && lastMessage.id) clearedChannels.set(channelId, lastMessage.id);
        applyChange(channelId);
    }

    // The GhostedUsersModal equivalent: a page listing every ghosted channel
    // with a Clear button per entry, plus Clear All.
    function openGhostedView() {
        if (!phoenix.ui || !phoenix.ui.openPage) return;
        const ghosted = Array.from(countedChannels);
        const sections = [];
        if (ghosted.length === 0) {
            sections.push({ type: "text", text: "No ghosts here!" });
        } else {
            for (const channelId of ghosted) {
                const name = getChannelDisplayName(channelId);
                const last = lastMessages.get(channelId);
                const date = last && last.timestamp ? formatMessageDate(last.timestamp) : "";
                sections.push({
                    type: "buttons",
                    title: date ? name + " \u00b7 " + date : name,
                    buttons: [{
                        label: "Clear",
                        onPress() {
                            clearChannelFromGhost(channelId);
                            openGhostedView(); // reopen so title and list stay fresh
                        }
                    }]
                });
            }
            sections.push({
                type: "buttons",
                buttons: [{
                    label: "Clear All",
                    primary: true,
                    onPress() {
                        for (const channelId of ghosted) clearChannelFromGhost(channelId);
                        openGhostedView();
                    }
                }]
            });
        }
        if (ghostedViewHandle) {
            try { ghostedViewHandle.close(); } catch (e) {}
            ghostedViewHandle = null;
        }
        try {
            ghostedViewHandle = phoenix.ui.openPage({
                title: "Ghosted Users (" + ghosted.length + ")",
                sections
            });
        } catch (e) {}
    }

    // ---- wiring ----

    if (phoenix.ui && phoenix.ui.addChannelDecoration) {
        try {
            iconRemover = phoenix.ui.addChannelDecoration({
                render(ctx) {
                    try { return renderGhost(ctx && ctx.channelId); } catch (e) { return null; }
                }
            });
        } catch (e) {}
    }

    if (phoenix.ui && phoenix.ui.addMenuAction) {
        // Channel menu: the original's gdm-context "unghost" item, which also
        // covers 1-on-1 DM rows in the DM list.
        try {
            phoenix.ui.addMenuAction({
                target: "channel",
                label: "unghost",
                visible(ctx) {
                    return !!(ctx && ctx.channelId && countedChannels.has(ctx.channelId));
                },
                onPress(ctx) {
                    if (ctx && ctx.channelId) clearChannelFromGhost(ctx.channelId);
                }
            });
        } catch (e) {}
        // User menu: the original's user-context "unghost" item.
        try {
            phoenix.ui.addMenuAction({
                target: "user",
                label: "unghost",
                visible(ctx) {
                    const userId = ctx && ctx.userId;
                    if (!userId) return false;
                    const list = userToChannels.get(userId) || [];
                    return list.some(id => countedChannels.has(id));
                },
                onPress(ctx) {
                    const userId = ctx && ctx.userId;
                    if (!userId) return;
                    const list = userToChannels.get(userId) || [];
                    for (const channelId of list) clearChannelFromGhost(channelId);
                }
            });
        } catch (e) {}
        // The exemptedChannels setting asks for channel IDs: copy them here.
        try {
            phoenix.ui.addMenuAction({
                target: "channel",
                label: "Copy ID",
                visible(ctx) {
                    return !!(ctx && ctx.channelId && dmChannels.has(ctx.channelId));
                },
                onPress(ctx) {
                    if (!ctx || !ctx.channelId) return;
                    try {
                        phoenix.ui.copy(ctx.channelId);
                        phoenix.ui.toast("Channel ID copied");
                    } catch (e) {}
                }
            });
        } catch (e) {}
    }

    async function seedLast(channelId) {
        try {
            const res = await phoenix.discord.get("/channels/" + channelId + "/messages?limit=1");
            if (!res.ok) return false;
            const data = res.json();
            if (Array.isArray(data) && data.length) {
                lastMessages.set(channelId, data[0]);
                return true;
            }
            return false;
        } catch (e) {
            return false;
        }
    }

    async function seedHistory() {
        if (!meId) {
            try {
                const me = await phoenix.discord.me();
                if (me && me.id) meId = me.id;
            } catch (e) {}
        }
        const failed = [];
        for (const channelId of Array.from(dmChannels.keys())) {
            if (!(await seedLast(channelId))) failed.push(channelId);
        }
        if (failed.length) {
            try { await phoenix.sleep(1500); } catch (e) {}
            for (const channelId of failed) await seedLast(channelId);
        }
        if (evaluateAll()) {
            refreshChannels();
            persist();
        }
    }

    function onMessage(payload, isEdit) {
        try {
            if (!payload || typeof payload !== "object") return;
            const channelId = payload.channel_id;
            if (typeof channelId !== "string") return;
            const type = payload.channel_type;
            if (type !== DM && type !== GROUP_DM) return;
            if (!dmChannels.has(channelId)) registerChannel({ id: channelId, type, recipients: [] });
            const author = payload.author;
            if (author && typeof author.id === "string") {
                users.set(author.id, { username: author.username || null, bot: !!author.bot });
                if (author.id !== meId) linkUser(author.id, channelId);
            }
            const previous = lastMessages.get(channelId);
            lastMessages.set(channelId, payload);
            const changed = evaluateChannel(channelId);
            // An edit keeps the message id but can change its content (the
            // "?" color), so redraw on edits too.
            if (changed || (isEdit && previous && previous.id === payload.id)) applyChange(channelId);
        } catch (e) {}
    }

    function onMessageDelete(payload) {
        try {
            if (!payload || typeof payload !== "object") return;
            const channelId = payload.channel_id;
            if (typeof channelId !== "string" || typeof payload.id !== "string") return;
            const last = lastMessages.get(channelId);
            if (!last) return;
            if (last.id === payload.id) {
                // The last message is gone: fetch the new one so tracking
                // falls back to the previous message, like MessageStore does.
                lastMessages.delete(channelId);
                void seedLast(channelId).then(() => {
                    if (evaluateChannel(channelId)) applyChange(channelId);
                });
            }
            if (evaluateChannel(channelId)) applyChange(channelId);
        } catch (e) {}
    }

    const readySig = phoenix.gateway["ready"];
    if (readySig) {
        phoenix.hook(readySig, {
            before(payload) {
                try {
                    if (payload && payload.user && typeof payload.user.id === "string") meId = payload.user.id;
                    if (payload && Array.isArray(payload.private_channels)) {
                        for (const channel of payload.private_channels) registerChannel(channel);
                    }
                } catch (e) {}
                void seedHistory();
            }
        });
    }

    const createSig = phoenix.gateway["messageCreate"];
    if (createSig) phoenix.on(createSig, payload => onMessage(payload, false));
    const updateSig = phoenix.gateway["messageUpdate"];
    if (updateSig) phoenix.on(updateSig, payload => onMessage(payload, true));
    const deleteSig = phoenix.gateway["messageDelete"];
    if (deleteSig) phoenix.on(deleteSig, onMessageDelete);

    if (phoenix.onAccountSwitch) {
        try {
            phoenix.onAccountSwitch(userId => {
                meId = typeof userId === "string" ? userId : null;
                dmChannels.clear();
                users.clear();
                userToChannels.clear();
                lastMessages.clear();
                countedChannels.clear();
                clearedChannels.clear();
                refreshChannels();
                void seedHistory();
            });
        } catch (e) {}
    }

    // Periodic sweep: drop channels whose last message has aged past the
    // inactive limit, the way the original's React re-renders re-check it.
    (async () => {
        while (running) {
            try { await phoenix.sleep(60000); } catch (e) {}
            if (!running) break;
            try {
                if (evaluateAll()) {
                    refreshChannels();
                    persist();
                }
            } catch (e) {}
        }
    })();

    phoenix.onUnload(() => {
        running = false;
        persist();
        try { if (iconRemover) iconRemover(); } catch (e) {}
        try { if (counterRemover) counterRemover(); } catch (e) {}
        try { if (ghostedViewHandle) ghostedViewHandle.close(); } catch (e) {}
    });
})();