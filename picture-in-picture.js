// @description Adds the Picture-in-Picture button to video messages; Phoenix has no DOM video player, so the floating PiP window can't open and the port says so on press.
// @version 1.0.0
// @author Mr2Fast
// @permissions
/*
 * PictureInPicture port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: PictureInPicture by Lumap (Vencord). The source records no version.
 *
 * What it does: keeps the original plugin's identity — a Picture-in-Picture
 * button gated by its own visibility rule (video/* MIME types, or mp4/webm/mov/
 * m4v/ogv/avi download URLs) — plus its Loop setting. On Sunbird the button
 * lives on video messages' long-press menu, the closest surface to the
 * original's video-player toolbar button.
 *
 * How it works: phoenix.ui.addMessageAction adds the row, and visible() runs
 * the original's shouldShowButton over each attachment's content_type/url, so
 * the row shows only where the original would have shown its button. onPress
 * reports that Phoenix has no DOM video player, so the floating PiP window
 * cannot open. The Loop switch is defined for fidelity; it has no effect
 * without a PiP window.
 *
 * Limitations:
 * - The original patches the video player's React toolbar (webpack) and clones
 *   the player's <video> element to call requestPictureInPicture(). Phoenix has
 *   no DOM, no webpack, and no PiP or video-playback API, so the always-on-top
 *   floating window cannot be opened. The port reports that on press instead of
 *   faking a window.
 * - The Loop setting only controls the cloned PiP video, so it does nothing
 *   here; it is kept so the settings surface still matches the original.
 * - The original's CSS (.vc-pip-button colour and hover) has no DOM counterpart.
 */
(() => {
    "use strict";

    const settings = phoenix.settings.define({
        loop: {
            type: "switch",
            title: "Loop PiP Video",
            description: "Whether to make the PiP video loop or not.",
            default: true
        }
    });

    // The original's visibility rule, kept verbatim. Vencord hands it a MIME
    // array joined with "/"; a Phoenix attachment carries a single content_type
    // string, so the join is preserved but fed the one string.
    function shouldShowButton(mimeType, downloadURL) {
        const normalizedMimeType = Array.isArray(mimeType) ? mimeType.join("/") : String(mimeType || "");
        if (normalizedMimeType.startsWith("video/")) return true;
        if (!downloadURL) return false;
        return /\.(mp4|webm|mov|m4v|ogv|avi)(?:$|[?#])/i.test(downloadURL);
    }

    function firstVideoAttachment(message) {
        if (!message || !Array.isArray(message.attachments)) return null;
        for (const attachment of message.attachments) {
            if (!attachment || typeof attachment !== "object") continue;
            if (shouldShowButton(attachment.content_type, attachment.url)) return attachment;
        }
        return null;
    }

    function report(text) {
        try {
            phoenix.ui.notify({ title: "Picture in Picture", body: text });
        } catch (_) {}
    }

    let remover = null;
    if (phoenix.ui && phoenix.ui.addMessageAction) {
        remover = phoenix.ui.addMessageAction({
            label: "Picture in Picture",
            visible: (ctx) => {
                try {
                    return !!ctx && !!ctx.message && !!firstVideoAttachment(ctx.message);
                } catch (_) {
                    return false;
                }
            },
            onPress: () => {
                // The original clones the player's <video> and calls
                // requestPictureInPicture(). Phoenix has no DOM and no PiP API,
                // so there is nothing to clone or float; say so instead of
                // faking a window.
                report("Phoenix has no DOM video player, so the floating Picture-in-Picture window cannot open here.");
            }
        });
    }

    phoenix.onUnload(() => {
        if (remover) {
            try { remover(); } catch (_) {}
        }
    });
})();