// @description Preview your message before sending it: a message-box button posts your current draft as a local preview message styled as yours.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord gateway messages
/*
 * PreviewMessage port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: PreviewMessage by Aria (Vencord's Devs.Aria). The source plugin
 * records no version of its own, so none is invented here.
 *
 * What it does: lets you preview your message before sending it. A button in
 * the message box posts the draft you are typing as a device-local message
 * styled as yours, so you can see how it will look without sending it to
 * Discord. Deleting the preview later is how you dismiss it.
 *
 * How it works: phoenix.ui.addComposerButton adds the eye button, mirroring the
 * original's ChatBarButton (dependency ChatInputButtonAPI). On press the plugin
 * resolves the open channel, reads the channel's draft, then posts it with
 * phoenix.messages.addLocal, passing the signed-in user's display name
 * (phoenix.discord.me()) as the sender - the counterpart of the original's
 * sendBotMessage(content: draft, author: UserStore.getCurrentUser()). A
 * messageDelete hook mirrors the original's flux MESSAGE_DELETE cleanup, and
 * phoenix.onUnload clears the plugin's own bookkeeping.
 *
 * Limitations:
 * - Phoenix exposes no documented composer-draft API. The draft is read
 *   best-effort by probing Phoenix's own cache (phoenix.stores.sql) for a
 *   drafts table; builds without one report that the draft could not be read.
 *   The original reads DraftStore directly (DraftType.ChannelMessage), which
 *   has no counterpart here.
 * - Attachment preview does not port. The original previews pending uploads
 *   through blob object URLs (URL.createObjectURL, image dimensions measured
 *   with a DOM Image, the SPOILER_ filename prefix, content_type undefined).
 *   QuickJS has no DOM or blobs, Phoenix hands plugins no pending-upload list,
 *   and addLocal carries no attachments - so previews are text-only, and the
 *   object-URL revocation on delete has nothing to revoke.
 * - The original hides its button while the composer is empty (no content and
 *   no attachments); Phoenix's composer buttons have no visibility callback,
 *   so the button always shows and an empty press just says there is nothing
 *   to preview.
 * - The original previews as a bot message carrying the full current-user
 *   object; Phoenix's local message carries a sender-name string only (no
 *   avatar), and when discord.me() is unavailable the sender falls back to
 *   addLocal's default "Phoenix".
 * - The original's cosmetic icon styling (scale 1.096 / translate nudge on the
 *   eye) has no counterpart; the port draws the eye as plain SVG, which desktop
 *   Phoenix renders in the message bar's icon color.
 */
(() => {
    "use strict";

    // The eye icon (the original's EyeIcon), as SVG source so desktop Phoenix
    // draws it in the message bar's icon color.
    const EYE_SVG =
        '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">' +
        '<path d="M12 4.5C7 4.5 2.7 7.5 1 12c1.7 4.5 6 7.5 11 7.5s9.3-3 11-7.5' +
        'c-1.7-4.5-6-7.5-11-7.5zM12 17c-2.8 0-5-2.2-5-5s2.2-5 5-5 5 2.2 5 5' +
        '-2.2 5-5 5zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>';

    // Mirrors the original's objectURLMap (preview message id -> channel). The
    // original stores blob object URLs there to revoke them on delete; QuickJS
    // has no URL.createObjectURL, so only the bookkeeping survives.
    const previewChannels = new Map();

    // Wrap a handler so a bad payload can never crash the runtime.
    function guard(fn) {
        return (...args) => {
            try {
                return fn(...args);
            } catch (_) {
                // Swallow: a bad payload must not take the engine down.
            }
        };
    }

    function toast(text) {
        try {
            phoenix.ui.toast(text);
        } catch (_) {}
    }

    function notify(text, danger) {
        // Phoenix's notify reads body for the message and accent (32-bit ARGB)
        // for the badge color; there is no text or variant option.
        try {
            phoenix.ui.notify({
                title: "Preview Message",
                body: text,
                accent: danger ? 0xFFFF0000 : undefined
            });
        } catch (_) {}
    }

    // The signed-in user's display name, so the preview reads as the user's own
    // message like the original's author: UserStore.getCurrentUser(). Returns
    // null when unavailable; the press then omits author and addLocal's default
    // sender ("Phoenix") is used.
    async function getAuthorName() {
        try {
            const me = await phoenix.discord.me();
            if (!me || typeof me !== "object") return null;
            const name = me.global_name || me.username;
            return typeof name === "string" && name ? name : null;
        } catch (_) {
            return null;
        }
    }

    // --- best-effort draft read ---
    // Phoenix has no documented draft API, so this probes Phoenix's own cache
    // once for a drafts table, then reads the open channel's draft from it.
    // Returns null when the build exposes no readable draft, or a string (which
    // may be empty) when a draft was read.
    let draftTable = null;
    let draftProbed = false;

    async function findDraftTable() {
        if (draftProbed) return draftTable;
        draftProbed = true;
        try {
            const rows = await phoenix.stores.sql("SELECT name FROM sqlite_master WHERE type = 'table'");
            if (Array.isArray(rows)) {
                for (const row of rows) {
                    const name = row && typeof row.name === "string" ? row.name : "";
                    if (name.toLowerCase().indexOf("draft") !== -1) {
                        draftTable = name;
                        break;
                    }
                }
            }
        } catch (_) {
            // Stays null: the probe failed, the build exposes no drafts.
        }
        return draftTable;
    }

    async function readDraft(channelId) {
        const table = await findDraftTable();
        if (!table) return null;

        // Cache tables store k/v rows (as seen on channels). Try the exact
        // channel key first, then a prefix match in case the key carries a
        // draft-type suffix like the original's channel+DraftType keys.
        const queries = [
            "SELECT CAST(v AS TEXT) AS v FROM " + table + " WHERE k = ?",
            "SELECT CAST(v AS TEXT) AS v FROM " + table + " WHERE k LIKE ?"
        ];
        const keys = [channelId, channelId + "%"];

        for (let i = 0; i < queries.length; i++) {
            let rows;
            try {
                rows = await phoenix.stores.sql(queries[i], keys[i]);
            } catch (_) {
                continue; // Wrong shape for this table; try the next key form.
            }
            if (!Array.isArray(rows) || !rows.length) continue;

            const raw = rows[0] ? rows[0].v : null;
            if (typeof raw !== "string" || !raw) return "";

            // A draft may be stored as plain text or as a JSON draft object;
            // take whichever string field holds the message text.
            try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object") {
                    for (const key of ["text", "content", "value"]) {
                        if (typeof parsed[key] === "string") return parsed[key];
                    }
                    return "";
                }
                return typeof parsed === "string" ? parsed : "";
            } catch (_) {
                return raw;
            }
        }
        // No row for this channel: an empty draft, not a failure.
        return "";
    }

    // The button press: resolve the channel, read the draft, post the preview.
    async function preview(ctx) {
        let channelId = ctx && typeof ctx.channelId === "string" ? ctx.channelId : null;
        if (!channelId && typeof phoenix.here === "function") {
            try {
                const here = phoenix.here();
                if (here && typeof here.channelId === "string") channelId = here.channelId;
            } catch (_) {
                // here() is absent on older runtimes; ignore.
            }
        }
        if (!channelId) {
            toast("Could not find the open channel.");
            return;
        }

        const draft = await readDraft(channelId);
        if (draft === null) {
            toast("Could not read the message box draft on this build.");
            return;
        }
        if (!draft.trim()) {
            toast("Nothing to preview - the message box is empty.");
            return;
        }

        // The preview lands device-locally, styled as the user's own message.
        const author = await getAuthorName();
        const id = phoenix.messages.addLocal(channelId, draft, author ? { author } : undefined);
        if (typeof id === "string" && id) previewChannels.set(id, channelId);
    }

    if (phoenix.ui && phoenix.ui.addComposerButton) {
        phoenix.ui.addComposerButton({
            icon: EYE_SVG,
            label: "Preview Message",
            onPress: guard(ctx => {
                preview(ctx).catch(err => notify(String((err && err.message) || err), true));
            })
        });
    } else {
        notify("This build's ui has no composer button support.", true);
    }

    // The original's flux MESSAGE_DELETE releases the preview's blob object
    // URLs. QuickJS has no blobs and addLocal carries no attachments, so there
    // is nothing to revoke; the hook is kept for the original's structure and
    // prunes the plugin's own bookkeeping instead.
    const deleteSig = phoenix.gateway ? phoenix.gateway.messageDelete : null;
    if (deleteSig) {
        phoenix.on(deleteSig, guard(payload => {
            const id = payload && typeof payload.id === "string" ? payload.id : null;
            if (id) previewChannels.delete(id);
        }));
    }

    // Hooks and settings go away on their own; the map above is the plugin's
    // own state, so it is undone here.
    phoenix.onUnload(() => {
        previewChannels.clear();
    });
})();