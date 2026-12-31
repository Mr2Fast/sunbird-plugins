// @description Pop out any chat into a small floating panel over Discord with a live message feed and a send box.
// @version 1.0.2
// @author Mr2Fast
// @permissions gateway discord
/*
 * MiniChat port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: MiniChat v0.8.9 by Snues.
 *
 * What it does: pops any channel out into a small floating panel over
 * Discord's window — a live text feed of its messages plus a send box. A
 * MiniChat button in the channel header opens the pop-out; pressing it again
 * closes it. Several channels can be popped out at once, like the original.
 *
 * How it works: phoenix.ui.addHeaderButton places the button in the channel
 * toolbar (desktop: after the member-list button, where the original patched
 * the header toolbar). phoenix.ui.showFloatingPanel draws the pop-out
 * (desktop only, draggable, with collapse and close controls); its handle
 * redraws the feed in place as messages arrive. Gateway hooks on
 * messageCreate/messageUpdate/messageDelete keep each open pop-out's feed
 * fresh — the same subscription the original's MESSAGE_CREATE ack ran on.
 * Sends go out as REST POST /channels/{id}/messages from the panel's send
 * box, and a best-effort ack mirrors the original's pop-out ack when this
 * build has an ack hook point. Pop-out history is seeded best-effort from
 * Phoenix's cache store, newest last, capped like the panel feed.
 *
 * Limitations:
 * - Desktop Phoenix has no separate OS windows. The pop-out is a floating
 *   panel inside Discord's window, so the original's "Always On Top" window
 *   stacking has no counterpart: the switch is kept with its name, note and
 *   default for parity, but the panel floats over the main view regardless.
 *   Maximize has no counterpart either — the panel chrome gives collapse and
 *   close only, matching the original's Minimize/Close buttons.
 * - The panel shows a capped text feed, not the real chat UI: no avatars,
 *   reactions, embed rendering, emoji picker or member sidebar. The original's
 *   React internals with no Phoenix counterpart: the ChatInputTypes.SIDEBAR
 *   patch (GIF/sticker buttons and auto-suggest), the fake-guild patch for
 *   GuildStore.getGuild(null), the thread parent guard, the
 *   UserGuildSettingsStore fallbacks, the CONNECTION_OPEN suspension and the
 *   theme/style syncing between windows.
 * - The guild icon shown in the original pop-out header has no header-image
 *   slot, and the original's sidebar-toolbar button (the CallChatSidebar
 *   patch) has no counterpart; the header button is the only placement.
 * - The cache seed is best effort: the messages table shape is not documented
 *   and rows are capped, so older history can be missed; the feed itself is
 *   capped at 80 messages while the original showed full scrollback.
 * - The ack is best effort: the ack hook point is probed once, and if this
 *   build has none nothing is sent (the client handles its own read state).
 */
(() => {
    "use strict";

    // The original's only setting, kept with its name, note and default. On
    // desktop Phoenix there is no separate window to stack above, so there is
    // nothing to re-apply when it flips; the panel always floats over the
    // main view. The switch stays for parity with the original.
    phoenix.settings.define({
        alwaysOnTop: {
            type: "switch",
            title: "Always On Top",
            description: "Keep popout windows above all others. Phoenix pop-outs are floating panels inside the window, so this has no effect there.",
            default: true
        }
    });

    // Channel types the original skips: forums and media channels have no
    // chat to pop out.
    const NON_CHAT = [15, 16];
    // The original showed full scrollback in React. The text feed is capped.
    const MAX_FEED = 80;
    const SEED_LIMIT = 60;

    // Open pop-outs: channelId -> entry. opening guards double presses while
    // a channel is still being read.
    const panels = new Map();
    const opening = new Set();

    function toast(text) {
        phoenix.ui.toast(text);
    }

    function notify(text, danger) {
        // Phoenix's notify reads body for the message and accent for the
        // badge color; there is no text or variant option.
        phoenix.ui.notify({
            title: "MiniChat",
            body: text,
            accent: danger ? 0xFFFF0000 : undefined
        });
    }

    function authorName(message) {
        const author = message && message.author;
        if (!author || typeof author !== "object") return "Unknown";
        return author.global_name || author.username || "Unknown";
    }

    function messageText(message) {
        const content = typeof message.content === "string" ? message.content : "";
        if (content) return content;
        if (Array.isArray(message.attachments) && message.attachments.length) return "[attachment]";
        if (Array.isArray(message.embeds) && message.embeds.length) return "[embed]";
        return "[message]";
    }

    // A DM and a group DM carry no channel name; their title comes from the
    // recipients. A regular channel keeps its own name.
    function channelTitle(channel) {
        if (typeof channel.name === "string" && channel.name) return channel.name;
        const recipients = Array.isArray(channel.recipients) ? channel.recipients : [];
        const names = recipients
            .map(r => (r && typeof r === "object") ? (r.global_name || r.username || "") : "")
            .filter(n => n);
        if (names.length) return names.join(", ");
        return "DM";
    }

    // One feed entry per message, deduped by id so the gateway event and the
    // REST response never double-add.
    function feedAdd(entry, message) {
        if (!message || typeof message.id !== "string" || typeof message.channel_id !== "string") return false;
        if (message.channel_id !== entry.channelId) return false;
        if (entry.feed.some(item => item.id === message.id)) return false;
        entry.feed.push({
            id: message.id,
            author: authorName(message),
            text: messageText(message)
        });
        if (entry.feed.length > MAX_FEED) entry.feed.splice(0, entry.feed.length - MAX_FEED);
        return true;
    }

    function renderSections(entry) {
        const sections = entry.feed.map(item => ({
            type: "text",
            title: item.author,
            text: item.text
        }));
        if (!sections.length) sections.push({ type: "text", text: "No messages yet." });
        sections.push({
            type: "field",
            title: "Message",
            description: "Type and press Send.",
            // Echo the typed text back so a redraw never drops it, and so the
            // runtime's record of the value it last gave stays current.
            value: entry.typed,
            onInput(text) {
                entry.typed = text;
                redraw(entry);
            }
        });
        sections.push({
            type: "buttons",
            buttons: [{ label: "Send", primary: true, onPress() { void send(entry); } }]
        });
        return sections;
    }

    function redraw(entry) {
        if (!entry || !entry.handle) return;
        try {
            entry.handle.update({ sections: renderSections(entry) });
        } catch (e) { /* a stale handle must not crash the runtime */ }
    }

    async function send(entry) {
        const text = (entry.typed || "").trim();
        if (!text) return;
        try {
            const res = await phoenix.discord.post("/channels/" + entry.channelId + "/messages", { content: text });
            if (!res.ok) {
                notify("Send failed: HTTP " + res.status, true);
                return;
            }
            entry.typed = "";
            // The gateway event also carries this message; feedAdd dedupes by id.
            try {
                const message = res.json();
                if (message && typeof message === "object") feedAdd(entry, message);
            } catch (e) { /* body may not be JSON */ }
            redraw(entry);
        } catch (err) {
            notify("Send failed: " + String((err && err.message) || err), true);
        }
    }

    // Best-effort history seed: read the channel's recent messages from
    // Phoenix's cache store. The table shape is not documented, so probe for
    // a messages-like table and accept both key/value blob rows and column
    // rows. Newest last, like the real chat.
    async function seedFeed(entry) {
        try {
            const tables = await phoenix.stores.sql("SELECT name FROM sqlite_master WHERE type = 'table'");
            let table = null;
            if (Array.isArray(tables)) {
                for (const row of tables) {
                    if (row && typeof row.name === "string" && /message/i.test(row.name)) {
                        table = row.name;
                        break;
                    }
                }
            }
            if (!table) return;
            const rows = await phoenix.stores.sql("SELECT * FROM " + table + " LIMIT 10000");
            const collected = [];
            if (Array.isArray(rows)) {
                for (const row of rows) {
                    if (!row || typeof row !== "object") continue;
                    if (typeof row.channel_id === "string") {
                        collected.push(row);
                    } else if (typeof row.v === "string") {
                        try {
                            const parsed = JSON.parse(row.v);
                            if (parsed && typeof parsed === "object") collected.push(parsed);
                        } catch (e) { /* not JSON */ }
                    }
                }
            }
            collected.sort((a, b) => String(a.timestamp || "").localeCompare(String(b.timestamp || "")));
            for (const message of collected.slice(-SEED_LIMIT)) feedAdd(entry, message);
        } catch (e) { /* the cache may hold no messages on this runtime */ }
    }

    function closePanel(channelId) {
        const entry = panels.get(channelId);
        if (!entry) return;
        panels.delete(channelId);
        try { entry.handle.close(); } catch (e) {}
    }

    async function openPanel(channelId) {
        if (opening.has(channelId)) return;
        // Pressing the button again toggles the pop-out closed, like the
        // original's getWindowOpen check.
        if (panels.has(channelId)) {
            closePanel(channelId);
            return;
        }
        if (typeof phoenix.ui.showFloatingPanel !== "function") {
            toast("Pop-outs need Desktop Phoenix.");
            return;
        }
        opening.add(channelId);
        try {
            let channel = null;
            try {
                const res = await phoenix.discord.get("/channels/" + channelId);
                if (res.ok) {
                    const parsed = res.json();
                    if (parsed && typeof parsed === "object") channel = parsed;
                }
            } catch (e) {}
            if (!channel || typeof channel.id !== "string") {
                notify("Could not read that channel.", true);
                return;
            }
            if (NON_CHAT.indexOf(channel.type) !== -1) {
                toast("That kind of channel has no chat to pop out.");
                return;
            }
            // The channel name, or for a DM the recipient's name.
            const name = channelTitle(channel);
            const entry = { channelId, name, feed: [], typed: "", handle: null };
            await seedFeed(entry);
            const handle = phoenix.ui.showFloatingPanel({
                title: name,
                sections: renderSections(entry),
                // The original opened at 500x450.
                width: 500,
                maxHeight: 450,
                onClose() {
                    // Like the original's beforeunload: drop the record when
                    // the pop-out's own close control is pressed.
                    panels.delete(channelId);
                }
            });
            if (!handle || typeof handle.close !== "function") {
                notify("Pop-outs need Desktop Phoenix.", true);
                return;
            }
            entry.handle = handle;
            panels.set(channelId, entry);
        } finally {
            opening.delete(channelId);
        }
    }

    // Best-effort mirror of the original's pop-out ack: while a pop-out is
    // open, each new message is acked so the channel stays read. The ack hook
    // point is probed once; if this build has none, nothing is sent. The
    // payload matches Discord's CHANNEL_ACK shape.
    let ackSig;
    let ackProbed = false;
    function findAckSig() {
        if (ackProbed) return ackSig;
        ackProbed = true;
        for (const name of ["channelAck", "messageAck", "ack"]) {
            try {
                const sig = phoenix.gateway[name];
                if (sig) {
                    ackSig = sig;
                    return ackSig;
                }
            } catch (e) {}
        }
        return null;
    }

    function ackChannel(channelId, messageId) {
        const sig = findAckSig();
        if (!sig) return;
        try {
            phoenix.enqueue(sig, { channel_id: channelId, message_id: messageId });
        } catch (e) {}
    }

    // The original's toolbar button, placed in the channel header/toolbar.
    let headerButton = null;
    if (phoenix.ui && phoenix.ui.addHeaderButton) {
        headerButton = phoenix.ui.addHeaderButton({
            icon: "res://ic_mana_panel_open",
            label: "MiniChat",
            onPress(ctx) {
                try {
                    // The header-button context carries a null channelId on this
                    // build (build_message_context is called with channel 0), so
                    // fall back to the live channel the button was pressed in.
                    let channelId = ctx && ctx.channelId;
                    if (!channelId) {
                        const here = phoenix.here ? phoenix.here() : null;
                        channelId = here && here.channelId;
                    }
                    if (!channelId) {
                        toast("No open channel.");
                        return;
                    }
                    void openPanel(channelId);
                } catch (e) {}
            }
        });
    } else {
        toast("MiniChat needs a Phoenix build with header buttons.");
    }

    // Keep every open pop-out's feed fresh, exactly where the original's
    // MESSAGE_CREATE subscription ran.
    const createSig = phoenix.gateway.messageCreate;
    if (createSig) {
        phoenix.on(createSig, message => {
            try {
                if (!message || typeof message.channel_id !== "string") return;
                const entry = panels.get(message.channel_id);
                if (!entry) return;
                if (feedAdd(entry, message)) redraw(entry);
                ackChannel(message.channel_id, typeof message.id === "string" ? message.id : undefined);
            } catch (e) {}
        });
    }

    const updateSig = phoenix.gateway.messageUpdate;
    if (updateSig) {
        phoenix.on(updateSig, message => {
            try {
                if (!message || typeof message.channel_id !== "string") return;
                const entry = panels.get(message.channel_id);
                if (!entry) return;
                let changed = false;
                for (const item of entry.feed) {
                    if (item.id === message.id) {
                        item.author = authorName(message);
                        item.text = messageText(message);
                        changed = true;
                    }
                }
                if (changed) redraw(entry);
            } catch (e) {}
        });
    }

    const deleteSig = phoenix.gateway.messageDelete;
    if (deleteSig) {
        phoenix.on(deleteSig, payload => {
            try {
                if (!payload || typeof payload.channel_id !== "string") return;
                const entry = panels.get(payload.channel_id);
                if (!entry || typeof payload.id !== "string") return;
                const before = entry.feed.length;
                entry.feed = entry.feed.filter(item => item.id !== payload.id);
                if (entry.feed.length !== before) redraw(entry);
            } catch (e) {}
        });
    }

    phoenix.onUnload(() => {
        try {
            if (headerButton) headerButton();
        } catch (e) {}
        panels.clear();
    });
})();