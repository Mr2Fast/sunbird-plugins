// @description Adds a button to the channel header that jumps to the first message in the channel.
// @version 1.0.0
// @author Mr2Fast
// @permissions hooks discord-read
/*
 * JumpToTop port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: JumpToTop (the source records no version number) by Devs.Kaerion.
 *
 * What it does: adds a button to the channel header that navigates to the
 * first message in the chat. The original hides the button on forum posts.
 *
 * How it works: the original patches Channel.renderHeaderToolbar to push an
 * up-arrow ChannelToolbarIcon (tooltip JUMP_TO_TOP, hidden when
 * channel.isForumPost()) whose click calls MessageActions.jumpToMessage({
 * channelId, messageId: channelId, flash: false, jumpType: "INSTANT" }),
 * scrolling instantly to the channel's first message. This port registers the
 * same button through phoenix.ui.addHeaderButton: chat header, left of search,
 * on mobile; in the channel toolbar after the member list button on desktop,
 * where the label is its tooltip. On press it first skips forum channels - one
 * REST channel read for type 15, mirroring the original isForumPost check -
 * then drives the raw view tree (phoenix.ui.find + dispatch) to scroll the
 * message list to its top. Every handler is guarded so a bad payload cannot
 * crash the runtime, and the button is released on unload.
 *
 * Limitations:
 * - Phoenix exposes no scroll/jump API, so the jump itself is a best-effort
 *   raw view-tree mapping (find the message list, dispatch "scrollToTop")
 *   rather than the original's MessageActions.jumpToMessage call. On desktop
 *   the raw view tree is a no-op shim, so the jump is inert there; on mobile
 *   it may act on the message list. Where nothing matches, the press reports
 *   that it could not jump instead of jumping silently.
 * - The reference documents no chat-list accessibilityId, so the port guesses
 *   the list node's prefix ("chat", "message", "scroller") and tries each.
 * - addHeaderButton has no visibility rule, so the button cannot be hidden on
 *   forum posts the way the original's renderJumpButton returns null; the port
 *   matches that intent by no-oping the press on forum channels instead.
 * - No up-arrow drawable is documented in the reference, so the port asks for
 *   res://ic_mana_arrow_up; an unknown name may leave the button iconless,
 *   with the label still serving as its tooltip.
 * - The source records no version number, so @version 1.0.0 here is the port's
 *   own version, not an inherited one.
 */
(() => {
    "use strict";

    const removers = [];

    // Wrap a handler so nothing a node/event hands us can crash the runtime.
    const guard = (fn) => {
        return (...args) => {
            try {
                return fn(...args);
            } catch (_) {
                // Swallow: a bad payload must not take the engine down.
            }
        };
    };

    function toast(text) {
        try {
            phoenix.ui.toast(text);
        } catch (_) {
            // Ignore.
        }
    }

    // Forum channel type (Channel Type 15), the one kind the original hides the
    // button on (channel.isForumPost()).
    const FORUM_TYPE = 15;

    // Best-effort jump. The original's MessageActions.jumpToMessage scrolls
    // instantly to the channel's first message; Phoenix has no scroll API, so
    // this finds the chat's message list in the raw view tree and dispatches a
    // scroll-to-top event on it. On desktop the tree is a no-op shim, so this
    // returns false there; on mobile it may act.
    function jumpToTop() {
        const ui = phoenix.ui;
        if (!ui || typeof ui.find !== "function") return false;

        const matches = [{ prefix: "chat" }, { prefix: "message" }, { prefix: "scroller" }];
        let nodes = [];
        for (const match of matches) {
            try {
                const found = ui.find(match);
                if (Array.isArray(found) && found.length) {
                    nodes = found;
                    break;
                }
            } catch (_) {
                // find may be unavailable; try the next match.
            }
        }
        if (!nodes.length) return false;

        for (const node of nodes) {
            try {
                if (ui.dispatch(node, "scrollToTop")) return true;
            } catch (_) {
                // Ignore this node and try the next.
            }
        }
        return false;
    }

    // Mirror the original's isForumPost gate with a REST channel read.
    async function isForum(channelId) {
        try {
            const res = await phoenix.discord.get("/channels/" + channelId);
            if (!res.ok) return false;
            const channel = res.json();
            return !!channel && channel.type === FORUM_TYPE;
        } catch (_) {
            // The request may be rejected until the app has made one of its
            // own; treat an unknown channel as not-a-forum and let the jump
            // attempt decide.
            return false;
        }
    }

    const onPress = async (ctx) => {
        try {
            const channelId = ctx && ctx.channelId;
            if (!channelId) {
                toast("No open channel.");
                return;
            }
            if (await isForum(channelId)) return;
            if (!jumpToTop()) {
                toast("Jump to top is not supported on this runtime.");
            }
        } catch (_) {
            // Swallow: a bad payload must not take the engine down.
        }
    };

    try {
        const button = phoenix.ui.addHeaderButton({
            icon: "res://ic_mana_arrow_up",
            label: "Jump to Top",
            onPress: onPress
        });
        if (button) removers.push(button);
    } catch (_) {
        // addHeaderButton may be unavailable on this runtime; degrade to a no-op.
    }

    phoenix.onUnload(() => {
        for (const remove of removers) {
            try {
                remove();
            } catch (_) {
                // Ignore teardown errors.
            }
        }
        removers.length = 0;
    });
})();