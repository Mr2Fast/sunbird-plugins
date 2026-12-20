// @description Send custom emoji for free: locked custom emoji leave the message box as images (or invisible markdown links), and the picker shows them without a Nitro lock.
// @version 1.11.3
// @author An0 (ported to Sunbird)
// @permissions messages http
/*
 * Port of FreeEmojis (EpicGazel/DiscordFreeEmojis) to Sunbird /
 * OpenCord Revived Phoenix.
 *
 * Credits: ported by Mr2Fast and Qwen4.
 * Ported from FreeEmojis v1.11.3 by An0 & EpicGazel (original).
 *
 * How the old features map:
 *
 * 1. "searchWithoutFetchingLatest" patch (locked emoji show up in the picker
 *    search) and the "getEmojiUnavailableReason" -> null patch (no lock shown
 *    on emoji): replaced by phoenix.messages.onEmojiPick. Registering that
 *    handler makes Phoenix count Nitro-required emoji as usable in the message
 *    box, so the picker and autocomplete show them without a lock. The handler
 *    itself returns nothing, so Phoenix inserts the <a?:name:id> token itself;
 *    the send hook below rewrites the token.
 *
 * 2. The message emoji "parse" patch (rewrite locked/invalid emoji tokens into
 *    cdn.discordapp.com URLs before send): replaced by phoenix.messages.onSend,
 *    which rewrites every <a?:name:id> token in outgoing message text. The
 *    token carries the name and id, so no emoji lookup is needed: "a" prefix
 *    marks animated emoji, exactly like the old originalName/animated logic.
 *
 * 3. Settings (useNativeEmojiSize, hideNitroCss, enableMiscellaneousCSS,
 *    invisibleEmojiLink): phoenix.settings.define, read live from the returned
 *    object. The old FreeEmojis.config.json defaults match the code defaults.
 *
 * 4. CSS (hideNitroCss + miscellaneous CSS): GAP. Sunbird's view model has no
 *    DOM, so the old CSS rules (shrinking the lock icon, hiding the server
 *    icon lock, hiding the "Unlock every emoji with Nitro" pop-up and the
 *    frequently-used divider, transparent Nitro background, 150px jumboable
 *    emoji, taller emoji drawer) have no stylesheet to hang on; Phoenix's
 *    native view tree carries no such CSS classes. The one piece that does map
 *    is hiding the "Send a gift" button, via ui.hide("composer.gift") while
 *    "Enable Miscellaneous CSS" is on.
 *
 * 5. Fidelity gap: the old plugin rewrote only LOCKED/invalid emoji; Nitro
 *    owners' own unlocked emoji kept their <a?:name:id> form. onSend receives
 *    only the text and cannot tell locked from unlocked without an emoji
 *    lookup, so this port rewrites every custom emoji token it sees. For a
 *    Nitro user that turns a native emoji into an embedded image; the picture
 *    is the same one Discord would render.
 */
(() => {
    const settings = phoenix.settings.define({
        useNativeEmojiSize: {
            type: "switch",
            title: "Use native emoji size",
            description: "Sends emoji at their native size. Otherwise every emoji is scaled to 48px, Discord's default size.",
            default: true
        },
        hideNitroCss: {
            type: "switch",
            title: "Hide Nitro CSS",
            description: "Hides Nitro upsell chrome with CSS. GAP: Sunbird has no DOM, so this does nothing here; the lock still hides in the picker via onEmojiPick.",
            default: true
        },
        enableMiscellaneousCSS: {
            type: "switch",
            title: "Enable Miscellaneous CSS",
            description: "Bigger emojis, taller emoji drawer, hidden gift button. Only the gift-button hide maps to Sunbird; the rest has no CSS to hang on.",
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
            // Invisible markdown link with the zero-width character, like the old
            // replacement; plain URL when the setting is off.
            // U+E0100, the same invisible character the old plugin used.
            return settings.invisibleEmojiLink ? "[\u{E0100}](" + url + ") " : url;
        });
    }

    // Rewrite locked emoji tokens on the way out, the old parse patch's job.
    phoenix.messages.onSend(text => {
        if (!text || text.indexOf("<") === -1) return;
        const rewritten = rewrite(text);
        if (rewritten !== text) return rewritten;
    });

    // Registering the pick handler is what unlocks the picker: Phoenix counts
    // Nitro-required emoji as usable in the message box, so the picker and
    // autocomplete show them without a lock. Returning nothing lets Phoenix
    // insert the <a?:name:id> token itself, which onSend then rewrites.
    phoenix.messages.onEmojiPick(() => {});

    // The one CSS piece that maps: hide the "Send a gift" button while the
    // miscellaneous setting is on. Everything else in that CSS group is a gap
    // (see the header note).
    if (phoenix.ui && phoenix.ui.hide && settings.enableMiscellaneousCSS) {
        const removeGift = phoenix.ui.hide("composer.gift");
        phoenix.onUnload(() => removeGift());
    }
})();