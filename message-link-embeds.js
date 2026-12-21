// @description Adds a preview to messages that link another message by its id.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway discord-read
/*
 * MessageLinkEmbeds port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: MessageLinkEmbeds by TheSun, Ven and RyanCaoDev (a Vencord plugin;
 * its source carries no version number of its own).
 *
 * What it does: when a message links another message by id
 * (discord.com/channels/<guild>/<channel>/<message>), a preview of the linked
 * message is drawn under it: which server or DM the message lives in, its
 * text, or a "[no content, N attachments and M embeds]" placeholder when none
 * of it can be shown. Linked messages are capped at five per message,
 * duplicates are skipped, and an ID list can blacklist or whitelist which
 * links get a preview.
 *
 * How it works: phoenix.ui.addMessageAccessory renders a text summary (with
 * Discord markup, so #channel and @user mentions draw) for each message whose
 * content contains a message link, keeping the original's guards: seen ids,
 * the five-message cap, and the embeddedBy chain that stops recursion. The
 * linked message is looked up in an in-memory cache first - kept warm by
 * caching messageCreate/messageUpdate gateway payloads, the port's stand-in
 * for the original's MessageStore - then fetched with
 * GET /channels/<id>/messages?limit=1&around=<id>, two retries like the
 * original's, verified by id, and cached. The channel is fetched from
 * GET /channels/<id>; a failed fetch stands in for the original's ChannelStore
 * lookup plus the VIEW_CHANNEL permission check. Settings keep the original's
 * names, defaults and meanings: automodEmbeds (always/prefer/never, default
 * never), listMode (blacklist/whitelist, default blacklist), the ID List, and
 * a button clearing the message cache.
 *
 * Limitations:
 * - No DOM/React. The original's rich embed draws the whole linked message as
 *   a real chat message inside an Embed; the port can only draw a text line.
 *   The author avatar/name and the automod embed's image thumbnails (resized
 *   to at most 400x300) have no counterpart, so images are counted for the
 *   placeholder logic but never drawn.
 * - Because rich embeds cannot be drawn, automodEmbeds "prefer" and "never"
 *   (which would fall back to the rich embed) show no preview at all; only
 *   "always" shows the text summary.
 * - messageBackgroundColor (the background/border around the embedded message)
 *   was CSS-only and is dropped; there is no background to paint.
 * - The original reads Discord's MessageStore and ChannelStore caches; the
 *   port keeps its own caches and fetches over REST instead.
 * - The embeddedBy anti-recursion chain is approximated: the port records it
 *   per fetched linked message, while an embedded message's own row is still
 *   rendered by its own accessory pass.
 * - The original's serialized fetch queue plus updateMessage re-render is
 *   replaced by awaiting the fetch inside the accessory render.
 */
(() => {
    "use strict";

    // The same regex the old plugin used, lookbehind included so links inside
    // markup are not matched. Group 1 is the channel id, group 2 the message id.
    const messageLinkRegex = /(?<!<)https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(?:\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})/g;
    const tenorRegex = /^https:\/\/(?:www\.)?tenor\.com\//;

    // In-memory caches, like the original's messageCache. channelCache also
    // remembers failed lookups as null so a dead link is not re-fetched.
    const cache = new Map();
    const channelCache = new Map();
    const embeddedByMap = new Map();

    const getCacheKey = (channelId, messageId) => channelId + ":" + messageId;

    const settings = phoenix.settings.define({
        automodEmbeds: {
            type: "select",
            title: "Automod Embeds",
            description: "Use automod embeds instead of rich embeds (smaller but less info). Note: rich embeds cannot be drawn in this port, so only \"always\" shows a preview.",
            options: [
                { value: "always", label: "Always use automod embeds" },
                { value: "prefer", label: "Prefer automod embeds, but use rich embeds if some content can't be shown" },
                { value: "never", label: "Never use automod embeds" }
            ],
            default: "never"
        },
        listMode: {
            type: "select",
            title: "ID List Mode",
            description: "Whether to use ID list as blacklist or whitelist.",
            options: [
                { value: "blacklist", label: "Blacklist" },
                { value: "whitelist", label: "Whitelist" }
            ],
            default: "blacklist"
        },
        idList: {
            type: "text",
            title: "ID List",
            description: "Guild/channel/user IDs to blacklist or whitelist (separate with comma).",
            multiline: true,
            default: ""
        },
        clearMessageCache: {
            type: "button",
            title: "Clear the linked message cache",
            description: "Drop every linked message this plugin fetched.",
            onPress() {
                cache.clear();
                channelCache.clear();
                embeddedByMap.clear();
            }
        }
    });

    // Same placeholder strings as the old noContent().
    function noContent(attachments, embeds) {
        if (!attachments && !embeds) return "";
        if (!attachments) return "[no content, " + embeds + " embed" + (embeds !== 1 ? "s" : "") + "]";
        if (!embeds) return "[no content, " + attachments + " attachment" + (attachments !== 1 ? "s" : "") + "]";
        return "[no content, " + attachments + " attachment" + (attachments !== 1 ? "s" : "") +
            " and " + embeds + " embed" + (embeds !== 1 ? "s" : "") + "]";
    }

    // Counts what the old getImages() collected, since the images themselves
    // cannot be drawn here: image attachments, image embeds, and non-tenor
    // gifv embeds (tenor ones count as rich content instead).
    function imageCount(message) {
        let count = 0;
        const attachments = Array.isArray(message.attachments) ? message.attachments : [];
        for (const a of attachments) {
            if (typeof a.content_type === "string" && a.content_type.startsWith("image/")) count += 1;
        }
        const embeds = Array.isArray(message.embeds) ? message.embeds : [];
        for (const e of embeds) {
            if (e.type === "image") count += 1;
            else if (typeof e.url === "string" && e.type === "gifv" && !tenorRegex.test(e.url)) count += 1;
        }
        return count;
    }

    // Same rule as the old requiresRichEmbed(): components, non-image
    // attachments, or embeds that are neither plain images nor non-tenor gifvs
    // need the rich embed.
    function requiresRichEmbed(message) {
        if (Array.isArray(message.components) && message.components.length) return true;
        const attachments = Array.isArray(message.attachments) ? message.attachments : [];
        if (attachments.some(a => !(typeof a.content_type === "string" && a.content_type.startsWith("image/")))) return true;
        const embeds = Array.isArray(message.embeds) ? message.embeds : [];
        if (embeds.some(e => e.type !== "image" && (e.type !== "gifv" || tenorRegex.test(e.url || "")))) return true;
        return false;
    }

    // Stands in for the old ChannelStore.getChannel: a failed fetch means no
    // access or no such channel, the same skip the old plugin made.
    async function getChannel(channelId) {
        if (channelCache.has(channelId)) return channelCache.get(channelId);
        let channel = null;
        try {
            const res = await phoenix.discord.get("/channels/" + channelId);
            if (res.ok) {
                const data = await res.json();
                if (data && typeof data === "object" && typeof data.id === "string") channel = data;
            }
        } catch (e) {
            channel = null;
        }
        channelCache.set(channelId, channel);
        return channel;
    }

    // The old fetchMessage(): limit=1 around the linked id, two retries, and
    // the id check so a wrong answer is not cached.
    async function fetchMessage(channelId, messageId) {
        for (let attempt = 0; attempt <= 2; attempt++) {
            try {
                const res = await phoenix.discord.get(
                    "/channels/" + channelId + "/messages?limit=1&around=" + messageId
                );
                if (!res.ok) throw new Error("status " + res.status);
                const list = await res.json();
                const msg = Array.isArray(list) ? list[0] : null;
                if (!msg || typeof msg !== "object" || msg.id !== messageId) return null;
                cache.set(getCacheKey(channelId, messageId), msg);
                return msg;
            } catch (e) {
                if (attempt < 2) await phoenix.sleep(500 * (attempt + 1));
            }
        }
        return null;
    }

    // The text stand-in for the embed: the old author line (channel label and
    // its mention) plus the old automod content rule - the message text, or
    // the no-content placeholder when it has none and content to hide.
    function summarize(message, channel) {
        let label;
        let mention;
        if (channel.type === 1) {
            const recipient = Array.isArray(channel.recipients) ? channel.recipients[0] : null;
            label = "Direct Message";
            mention = recipient && recipient.id ? "<@" + recipient.id + ">" : "Direct Message";
        } else {
            label = channel.type === 3 ? "Group DM" : "Server";
            mention = "<#" + channel.id + ">";
        }

        const attachments = Array.isArray(message.attachments) ? message.attachments : [];
        const embeds = Array.isArray(message.embeds) ? message.embeds : [];
        const content = typeof message.content === "string" ? message.content : "";
        const body = content || (attachments.length <= imageCount(message)
            ? ""
            : noContent(attachments.length, embeds.length));

        const header = label + " - " + mention;
        return body ? header + "\n" + body : header;
    }

    async function renderEmbed(ctx) {
        try {
            const message = ctx && ctx.message;
            if (!message || typeof message.content !== "string" || !message.content) return null;

            // Settings are read fresh each render, like the old settings.store.
            const embedMode = settings.automodEmbeds;
            const listMode = settings.listMode;
            const idList = String(settings.idList || "");
            const embeddedBy = embeddedByMap.get(message.id) || [];

            const summaries = [];
            const seen = new Set();
            let count = 0;

            messageLinkRegex.lastIndex = 0;
            let match;
            while ((match = messageLinkRegex.exec(message.content)) !== null) {
                const channelId = match[1];
                const messageId = match[2];

                // Same guards as the old loop: already embedded by this chain,
                // chain deeper than two, duplicate, or past five links.
                if (embeddedBy.includes(messageId) || embeddedBy.length > 2 || seen.has(messageId) || count >= 5) continue;
                seen.add(messageId);
                count += 1;

                const channel = await getChannel(channelId);
                if (!channel) continue;

                // Same ID-list rule as the old plugin, substring match included.
                const authorId = message.author && message.author.id;
                const isListed = [channel.guild_id, channelId, authorId].some(id => id && idList.includes(id));
                if (listMode === "blacklist" && isListed) continue;
                if (listMode === "whitelist" && !isListed) continue;

                let linked = cache.get(getCacheKey(channelId, messageId));
                if (!linked) {
                    linked = await fetchMessage(channelId, messageId);
                    if (!linked) continue;
                }

                // The old choice of automod vs rich embed. Rich embeds cannot
                // be drawn here, so only the automod styles survive: "always"
                // always, "prefer" only when nothing needs the rich embed.
                if (embedMode !== "always" && !(embedMode === "prefer" && !requiresRichEmbed(linked))) continue;

                embeddedByMap.set(messageId, embeddedBy.concat([message.id]));
                summaries.push(summarize(linked, channel));
            }

            if (!summaries.length) return null;
            return { text: summaries.join("\n"), markup: true };
        } catch (e) {
            return null;
        }
    }

    if (phoenix.ui && phoenix.ui.addMessageAccessory) {
        phoenix.ui.addMessageAccessory({ render: renderEmbed });
    }

    // Keep the cache warm from gateway events, the port's stand-in for the
    // MessageStore feed the old plugin relied on. Every handler is guarded.
    function cacheFromGateway(payload) {
        try {
            if (!payload || typeof payload !== "object") return;
            if (typeof payload.id !== "string" || typeof payload.channel_id !== "string") return;
            cache.set(getCacheKey(payload.channel_id, payload.id), payload);
        } catch (e) {}
    }

    const createSig = phoenix.gateway && phoenix.gateway.messageCreate;
    if (createSig) phoenix.on(createSig, cacheFromGateway);

    const updateSig = phoenix.gateway && phoenix.gateway.messageUpdate;
    if (updateSig) phoenix.on(updateSig, cacheFromGateway);

    phoenix.onUnload(() => {
        cache.clear();
        channelCache.clear();
        embeddedByMap.clear();
    });
})();