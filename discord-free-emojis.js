// @description Send custom emoji for free: locked custom emoji leave the message box as images (or invisible markdown links), and the picker shows them without a Nitro lock.
// @version 1.12.0
// @author Mr2Fast and Qwen4
// @permissions messages http
/*
 * FreeEmojis port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: FreeEmojis v1.11.3 by An0 & EpicGazel.
 *
 * What it does: locked (Nitro) custom emoji become usable — the picker shows
 * them without a lock, and they send as plain images instead of token text.
 *
 * How it works: phoenix.messages.onEmojiPick makes Phoenix count Nitro emoji
 * as usable (no lock in picker/autocomplete); phoenix.messages.onSend then
 * rewrites every <a?:name:id> token into a cdn.discordapp.com image URL
 * (48px by default, native size optional). The "Send a gift" button is hidden.
 * Sunbird has no DOM, so the original's CSS tweaks have no counterpart.
 * Note: every custom emoji token is rewritten, not just locked ones — for a
 * Nitro owner this embeds their own emoji as the same image Discord renders.
 */
(() => {
    const settings = phoenix.settings.define({
        useNativeEmojiSize: {
            type: "switch",
            title: "Use native emoji size",
            description: "Sends emoji at their native size. Otherwise every emoji is scaled to 48px, Discord's default size.",
            default: false
        },
        invisibleEmojiLink: {
            type: "switch",
            title: "Invisible emoji link",
            description: "If on, emoji are embedded as an invisible markdown link. If off, they are sent as a plain URL.",
            default: true
        }
    });

    // Same token shape the old parser produced: <:name:id> or <a:name:id>.
    const TOKEN = /<a?:[^:]+:\d+>/g;

    function buildUrl(id, animated, index) {
        // Same URL building as the old replaceEmoji. The index keeps duplicate
        // emoji from collapsing into a single embed.
        let url = "https://cdn.discordapp.com/emojis/" + id + ".webp?quality=lossless&" + index;
        if (!settings.useNativeEmojiSize) url += "&size=48";
        if (animated) url += "&animated=true";
        return url;
    }

    function rewrite(text) {
        let index = 0;
        return text.replace(/<(a)?:([^:]+):(\d+)>/g, (token, animated, name, id) => {
            const url = buildUrl(id, !!animated, index++);
            // Invisible markdown link (U+E0100) when enabled; plain URL otherwise.
            return settings.invisibleEmojiLink ? "[\u{E0100}](" + url + ") " : url;
        });
    }

    // Rewrite emoji tokens on the way out (the old parse patch's job).
    phoenix.messages.onSend(text => {
        if (!text || text.indexOf("<") === -1) return;
        const rewritten = rewrite(text);
        if (rewritten !== text) return rewritten;
    });

    // This is what unlocks the picker: returning nothing lets Phoenix insert
    // the token itself, which onSend then rewrites.
    phoenix.messages.onEmojiPick(() => {});

    // Hide the "Send a gift" button (the one CSS piece that maps to Sunbird).
    if (phoenix.ui && phoenix.ui.hide) {
        const removeGift = phoenix.ui.hide("composer.gift");
        phoenix.onUnload(() => removeGift());
    }
})();