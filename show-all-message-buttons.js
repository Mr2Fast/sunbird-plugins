// @description Toggle a message's pin with a double tap, and optionally delete messages with a single click - no shift key required.
// @version 1.0.1
// @author Mr2Fast
// @permissions hooks discord-write
/*
 * ShowAllMessageButtons port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: ShowAllMessageButtons by Nuckyz (the source records no version number).
 *
 * What it does: makes the message delete and pin buttons frictionless. The
 * original always expands Discord's hover toolbar so every message button shows
 * regardless of the shift key, removes the shift requirement from the delete
 * and pin buttons, and can keep the quick-react buttons visible when the full
 * menu is open.
 *
 * How it works: Sunbird has no DOM, so the hover toolbar itself cannot be
 * patched. This port wires the same intent onto Phoenix's desktop row events:
 *   - a plain single click on a message row deletes it, but only when No Shift
 *     Delete is enabled (it defaults off so ordinary clicks do not delete),
 *   - a plain double tap toggles that message's pin (No Shift Pin).
 * Delete and pin go through Discord's own REST endpoints - the same calls the
 * original's MessageActions.deleteMessage and PinActions.pinMessage make - and
 * the client re-renders from the resulting gateway events. Pinning follows the
 * original's toggle logic: unpin when the message is already pinned, pin
 * otherwise. Every row handler is guarded so a bad payload cannot crash the
 * runtime, modifier clicks are left to Discord, and all listeners are released
 * on unload.
 *
 * Limitations:
 *   - The original's React/@webpack patches (the always-expanded isExpanded
 *     rewrite and the quick-react condition) have no DOM counterpart here, so
 *     the hover toolbar itself is not changed; the delete/pin intent is
 *     delivered as direct row gestures instead.
 *   - "Hide quick reacts" is kept as a setting for fidelity, but quick-react
 *     buttons are drawn inside Discord's hover toolbar, which no plugin API
 *     here reaches, so that setting is inert in Sunbird. Its original
 *     restartNeeded flag is moot: Phoenix settings apply live.
 *   - rowClick/rowDoubleTap are a desktop Phoenix surface; mobile Phoenix does
 *     not report them, so the port is inert on phones.
 *   - On macOS the row events cannot report held modifier keys, so a modifier
 *     click there is treated like a plain click.
 *   - If the runtime emits rowClick events as part of a double tap, the delete
 *     fires before the pin toggle; toggle No Shift Pin to avoid it.
 *   - The source records no version number, so @version 1.0.0 is the port's
 *     own version, not an inherited one.
 */

(() => {
    "use strict";

    const settings = phoenix.settings.define({
        noShiftDelete: {
            type: "switch",
            title: "No Shift Delete",
            description: "Remove requirement to hold shift for deleting a message. When enabled, a plain single click deletes the message.",
            default: false
        },
        noShiftPin: {
            type: "switch",
            title: "No Shift Pin",
            description: "Remove requirement to hold shift for pinning a message.",
            default: true
        },
        noQuickReacts: {
            type: "switch",
            title: "Hide Quick Reacts",
            description: "Hide quick reacts. By default, showing the full menu hides quick react buttons. Inert in Sunbird: the hover toolbar is not plugin-reachable here.",
            default: true
        }
    });

    const removers = [];

    function notify(text, danger) {
        // Phoenix's notify reads body for the text and accent (32-bit ARGB) for
        // the badge color; there is no text or variant option.
        try {
            phoenix.ui.notify({
                title: "Show All Message Buttons",
                body: text,
                accent: danger ? 0xFFFF0000 : undefined
            });
        } catch (_) {
            // Cosmetic only; never let a failed notify crash the runtime.
        }
    }

    // Resolve the channel for a row event: prefer the event's own channel, then
    // the cached message, then phoenix.here(). Guarded at every step.
    function channelOf(ev) {
        if (ev && typeof ev.channelId === "string" && ev.channelId) return ev.channelId;
        const msg = ev && ev.message;
        if (msg && typeof msg.channel_id === "string" && msg.channel_id) return msg.channel_id;
        try {
            if (typeof phoenix.here === "function") {
                const here = phoenix.here();
                if (here && typeof here.channelId === "string" && here.channelId) return here.channelId;
            }
        } catch (_) {
            // here is optional; fall through to null.
        }
        return null;
    }

    // The original's deleteMessage: MessageActions.deleteMessage(channel_id, id).
    async function deleteMessage(channelId, messageId) {
        try {
            const res = await phoenix.discord.delete(`/channels/${channelId}/messages/${messageId}`);
            if (!res.ok) notify(`Delete failed (${res.status}).`, true);
        } catch (e) {
            notify("Delete failed.", true);
        }
    }

    // The original's toggleMessagePin: unpin when already pinned, pin otherwise.
    async function toggleMessagePin(message) {
        try {
            const pinned = message.pinned === true;
            const path = `/channels/${message.channel_id}/pins/${message.id}`;
            const res = pinned
                ? await phoenix.discord.delete(path)
                : await phoenix.discord.put(path);
            if (!res.ok) notify(`${pinned ? "Unpin" : "Pin"} failed (${res.status}).`, true);
        } catch (e) {
            notify("Pin toggle failed.", true);
        }
    }

    // True when the event carries no modifier keys, i.e. it is a plain click or
    // double tap. A missing held block (macOS cannot report keys) counts as plain.
    function isPlainEvent(ev) {
        const held = ev && ev.held;
        if (!held) return true;
        return !(held.shift || held.ctrl || held.alt || held.backspace);
    }

    if (phoenix.ui && typeof phoenix.ui.onEvent === "function") {
        // A plain single click deletes the message: the original removed the
        // shift gate from the delete button, and here that becomes one click.
        const removeDelete = phoenix.ui.onEvent(
            "rowClick",
            function (ev) {
                try {
                    if (!settings.noShiftDelete) return false;
                    if (!isPlainEvent(ev)) return false;
                    const messageId = ev && typeof ev.messageId === "string" ? ev.messageId : null;
                    if (!messageId) return false;
                    const channelId = channelOf(ev);
                    if (!channelId) return false;
                    deleteMessage(channelId, messageId);
                    return true; // consumed
                } catch (_) {
                    return false; // a bad payload must not consume or crash
                }
            },
            { intercept: true }
        );
        if (typeof removeDelete === "function") removers.push(removeDelete);

        // A plain double tap toggles the pin: the original removed the shift
        // gate from the pin button, and here that becomes one double tap.
        const removePin = phoenix.ui.onEvent(
            "rowDoubleTap",
            function (ev) {
                try {
                    if (!settings.noShiftPin) return false;
                    if (!isPlainEvent(ev)) return false;
                    const messageId = ev && typeof ev.messageId === "string" ? ev.messageId : null;
                    if (!messageId) return false;
                    const channelId = channelOf(ev);
                    if (!channelId) return false;
                    const cached = ev && ev.message;
                    const message = {
                        id: messageId,
                        channel_id: channelId,
                        // Only trust a boolean pinned flag; otherwise treat as unpinned.
                        pinned: cached && typeof cached.pinned === "boolean" ? cached.pinned : false
                    };
                    toggleMessagePin(message);
                    return true; // consumed
                } catch (_) {
                    return false;
                }
            },
            { intercept: true }
        );
        if (typeof removePin === "function") removers.push(removePin);
    }

    phoenix.onUnload(() => {
        for (let i = 0; i < removers.length; i++) {
            try {
                removers[i]();
            } catch (_) {
                // Ignore teardown failures.
            }
        }
        removers.length = 0;
    });
})();