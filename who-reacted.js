// @description Shows who reacted to a message: each reaction's reactors are listed under the message.
// @version 1.0.1
// @author Mr2Fast
// @permissions gateway discord-read
/*
 * WhoReacted port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: WhoReacted by Ven, KannaDev, newwares, paige, BioTomateDE (the source declares no version).
 *
 * What it does: shows who reacted to a message. For every reaction on a
 * message it lists the users who reacted with it.
 *
 * How it works: a message accessory draws a line under each message. For
 * every reaction it runs the original's REST call through phoenix.discord.get
 * — GET /channels/{cid}/messages/{mid}/reactions/{name:id} with limit 100 —
 * caches reactors per message+emoji like the original, and paces fetches
 * 250ms apart like its queue. Reaction gateway events (hooked when the build
 * carries them) drop that message's cache and redraw its line, so the list
 * stays live. Settings mirror the original: clickableAvatars (reactor names
 * as clickable <@id> mentions that open their profile, or plain names),
 * reactionLimit (skip messages with more reactions), reactorLimit (hide
 * reactions with more reactors, 0 always shows), disableReadOnlyChannels
 * (skip channels the user cannot send in).
 *
 * Limitations: Phoenix has no DOM, so the original's clickable avatar row
 * beside each reaction has no counterpart — reactors render as text under
 * the message, and clickableAvatars maps to mentions vs plain names rather
 * than to click behavior. Blocked/ignored filtering leans on
 * NoBlockedMessagesPlugin, which Phoenix has no plugin manager to ask. The
 * original's USER_UPDATE dispatch and scroll-position guard have no
 * equivalent. Reaction type (normal vs burst) is not exposed on Phoenix's
 * Reaction, so reactors are fetched once per emoji. The read-only check
 * approximates PermissionStore.can(SEND_MESSAGES) with the channel's own
 * permissions bit and caches it per channel.
 */
(() => {
    const settings = phoenix.settings.define({
        clickableAvatars: {
            type: "switch",
            title: "Clickable avatars",
            description: "If on, reactor names are clickable mentions that open their profile. If off, they are plain names.",
            default: true
        },
        reactionLimit: {
            type: "number",
            title: "Reaction limit",
            description: "Messages with more reactions than this are skipped. The original was a 1-10 slider.",
            default: 8
        },
        reactorLimit: {
            type: "number",
            title: "Reactor limit",
            description: "Reactions with more reactors than this are hidden. 0 always shows them.",
            default: 0
        },
        disableReadOnlyChannels: {
            type: "switch",
            title: "Disable read-only channels",
            description: "Hide reactions in channels the user cannot send messages in.",
            default: false
        }
    });

    // The original's reaction cache, keyed like getReactionsWithQueue.
    const reactions = {};

    // Same pacing as the original's queue: one fetch at a time, 250ms apart.
    let queueTail = Promise.resolve();
    function enqueue(fn) {
        const run = queueTail.then(fn);
        queueTail = run.then(() => phoenix.sleep(250)).catch(() => {});
        return run;
    }

    function fetchReactions(message, emoji) {
        // The original's RestAPI.get: same emoji key, same limit.
        const key = emoji.name + (emoji.id ? ":" + emoji.id : "");
        const path = "/channels/" + message.channel_id + "/messages/" + message.id +
            "/reactions/" + encodeURIComponent(key) + "?limit=100";
        return phoenix.discord.get(path).then(res => {
            if (!res.ok) return [];
            const users = res.json();
            return Array.isArray(users) ? users : [];
        });
    }

    function getReactions(message, emoji) {
        const key = message.id + ":" + emoji.name + ":" + (emoji.id || "");
        let entry = reactions[key];
        if (!entry) {
            entry = { fetched: false, users: [], pending: null };
            reactions[key] = entry;
        }
        // Like the original, fetched is marked before the call so concurrent
        // renders of the same reaction share one request.
        if (entry.fetched) return Promise.resolve(entry.users);
        if (entry.pending) return entry.pending;
        entry.fetched = true;
        entry.pending = enqueue(() => fetchReactions(message, emoji))
            .then(users => { entry.users = users; })
            // The original only console.errors on failure; empty list then.
            .catch(() => {})
            .then(() => entry.users);
        return entry.pending;
    }

    const readOnly = {};

    function isReadOnly(channelId) {
        if (channelId in readOnly) return Promise.resolve(readOnly[channelId]);
        return phoenix.discord.get("/channels/" + channelId).then(res => {
            if (!res.ok) return false;
            const channel = res.json();
            // The original: private channels are never read-only, otherwise
            // it checks SEND_MESSAGES (bit 10). Phoenix has no permission
            // store, so the bit is read from the channel's own field when
            // present.
            if (!channel || channel.type === 1) return false;
            if (typeof channel.permissions !== "number") return false;
            return (channel.permissions & 1024) === 0;
        }).catch(() => false).then(result => {
            readOnly[channelId] = result;
            return result;
        });
    }

    function emojiToken(emoji) {
        if (emoji.id) {
            return "<" + (emoji.animated ? "a" : "") + ":" + emoji.name + ":" + emoji.id + ">";
        }
        return emoji.name || "";
    }

    function reactorLabel(user) {
        // clickableAvatars maps to clickable mentions (which open the profile
        // on click) versus plain names — Phoenix has no avatar row to click.
        if (settings.clickableAvatars) return "<@" + user.id + ">";
        return user.global_name || user.username || "?";
    }

    // Phoenix's desktop runtime hands message accessories only the message id
    // (no cached message on the context), so the message is fetched over REST
    // and cached per message. The channel comes from phoenix.here(), the
    // channel currently being viewed, which is where the rendered message is.
    const messageCache = {};

    function getMessage(channelId, messageId) {
        if (messageId in messageCache) return Promise.resolve(messageCache[messageId]);
        return phoenix.discord.get("/channels/" + channelId + "/messages/" + messageId)
            .then(res => {
                if (!res.ok) return null;
                const message = res.json();
                messageCache[messageId] = message;
                return message;
            })
            .catch(() => null);
    }

    async function render(ctx) {
        const messageId = ctx.messageId;
        const here = phoenix.here();
        const channelId = ctx.channelId || (here && here.channelId) || null;
        if (!messageId || !channelId) return null;
        const message = await getMessage(channelId, messageId);
        if (!message || !Array.isArray(message.reactions) || message.reactions.length === 0) return null;
        if (message.reactions.length > settings.reactionLimit) return null;
        if (settings.disableReadOnlyChannels && await isReadOnly(message.channel_id)) return null;

        const lines = [];
        for (const reaction of message.reactions) {
            const emoji = reaction.emoji;
            if (!emoji || !emoji.name) continue;
            const users = await getReactions(message, emoji);
            if (settings.reactorLimit !== 0 && users.length > settings.reactorLimit) continue;
            if (users.length === 0) continue;
            // The original shows at most 5 avatars per reaction.
            const shown = users.slice(0, 5).map(reactorLabel).join(" ");
            lines.push(emojiToken(emoji) + "  " + shown);
        }
        if (lines.length === 0) return null;
        return { text: lines.join("\n"), markup: true };
    }

    let accessory = null;
    if (phoenix.ui && phoenix.ui.addMessageAccessory) {
        accessory = phoenix.ui.addMessageAccessory({ render });
    }

    // Live refresh: reaction events drop the message's cache and redraw its
    // line. The events are not typed in Phoenix, so each hook point is
    // checked and skipped when a build lacks it.
    function invalidate(messageId) {
        for (const key in reactions) {
            if (key.indexOf(messageId + ":") === 0) delete reactions[key];
        }
        delete messageCache[messageId];
    }

    function onReactionEvent(payload) {
        try {
            if (!payload || !payload.message_id) return;
            invalidate(payload.message_id);
            if (accessory && accessory.update) accessory.update(payload.message_id);
        } catch (e) {}
    }

    const gateway = phoenix.gateway || {};
    const events = ["messageReactionAdd", "messageReactionRemove", "messageReactionRemoveAll"];
    for (const event of events) {
        const sig = gateway[event];
        if (sig) phoenix.on(sig, onReactionEvent);
    }

    phoenix.onUnload(() => {
        if (accessory) {
            try { accessory(); } catch (e) {}
        }
    });
})();