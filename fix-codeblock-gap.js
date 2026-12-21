// @description Removes the gap between code blocks and the text below them.
// @version 1.0.0
// @author Mr2Fast
// @permissions messages
/*
 * FixCodeblockGap port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: FixCodeblockGap by Grzesiek11 (Vencord plugin). The source header and
 * README carry no version number, so none is invented here.
 *
 * What it does: removes the visual gap between a code block and the text below it.
 *
 * How it works: the original Vencord plugin patches a regex inside Discord's webpack
 * bundle, appending an optional trailing newline (`\n?`) to the code-block regex:
 *
 *   /^```(?:([a-z0-9_+\-.#]+?)\n)?\n*([^\n][^]*?)\n*```/   ->   same pattern + `\n?`
 *
 * That makes the code block's match absorb the newline right after the closing fence,
 * so the text below starts without a leading newline and the gap disappears. Phoenix
 * has no webpack and no DOM, so the native renderer's code-block segmentation cannot
 * be patched directly. The only text lever Phoenix exposes is phoenix.messages.onSend,
 * so the port runs the same pattern over outgoing text and absorbs that trailing
 * newline at the content level: the single newline right after each closing fence is
 * dropped, so the text below starts immediately after the fence with no empty line.
 *
 * Limitations:
 * - The original is a webpack regex patch inside Discord's renderer. Phoenix renders
 *   natively with no webpack/DOM API, so there is no direct counterpart for that patch;
 *   the renderer-level spacing cannot be adjusted through any typed API.
 * - phoenix.messages.onSend only rewrites outgoing messages. Messages received from
 *   other users are drawn by the native renderer and cannot be rewritten here.
 * - The rewrite changes the sent bytes: the newline after the closing fence is removed,
 *   so other clients see "```text" where the author typed "```\ntext". If a client's
 *   parser does not close the block on "```", the text below could be pulled into the
 *   code block.
 * - Only one newline after the fence is absorbed (matching the original's `\n?`), so a
 *   blank line between the code block and the text below is only partially collapsed.
 */
(() => {
    "use strict";

    // The original code-block pattern, verbatim from the source plugin's patch, minus the
    // `^` anchor so it can find every code block in the whole message (Discord applies the
    // anchored regex per segment inside its bundle).
    const CODEBLOCK = /```(?:([a-z0-9_+\-.#]+?)\n)?\n*([^\n][^]*?)\n*```/g;

    // Reproduce the original patch's effect at the content level: for each code block,
    // absorb the optional trailing newline the patched regex adds (`\n?`) by dropping the
    // single newline right after the closing fence, so the text below starts immediately
    // after the fence with no leading empty line.
    function absorbTrailingNewline(text) {
        let out = "";
        let last = 0;
        let changed = false;
        CODEBLOCK.lastIndex = 0;
        let match;
        while ((match = CODEBLOCK.exec(text)) !== null) {
            const end = match.index + match[0].length;
            out += text.slice(last, end);
            last = end;
            // Absorb only when something follows the fence; a newline at the very end has
            // no text below to de-gap, so it is left alone.
            if (end < text.length && text.charAt(end) === "\n") {
                last = end + 1;
                changed = true;
            }
        }
        if (!changed) return text;
        out += text.slice(last);
        return out;
    }

    // Rewrite outgoing messages (the only text lever Phoenix exposes). Guarded so a bad
    // payload cannot crash the runtime.
    const remover = phoenix.messages.onSend((text) => {
        try {
            if (typeof text !== "string" || text.indexOf("```") === -1) return;
            const rewritten = absorbTrailingNewline(text);
            if (rewritten !== text) return rewritten;
        } catch (e) {
            // Swallow: a malformed payload must not take the runtime down.
        }
    });

    phoenix.onUnload(() => {
        try { remover(); } catch (e) {}
    });
})();