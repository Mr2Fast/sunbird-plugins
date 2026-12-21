// @description Fixes the annoying "We dropped the magnifying glass!" search error: offsets past Discord's 5000 cap flip the sort order and re-anchor the offset.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord
/*
 * SearchFix port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: SearchFix by EquicordDevs.Jaxx (Equicord, a Vencord fork; the
 * source states no version of its own).
 *
 * What it does: fixes the annoying "We dropped the magnifying glass!" search
 * error. Discord only allows a search offset of 5000, so the original keeps
 * every search query inside that cap: past offset 5000 it flips the sort
 * order and lands on offset 0, so the search bar never asks for a page
 * Discord refuses.
 *
 * How it works: the original patched Discord's internal SearchQueryStore so
 * every assigned search query ran one transform (main(query)): past offset
 * 5000 it flips sort_order and re-anchors the offset. Phoenix has no
 * webpack/store patching, so the port intercepts outgoing search REST calls
 * (phoenix.discord.onRequest on any path containing "/messages/search", which
 * covers guild and channel search) and applies the identical transform to the
 * request's offset and sort_order query params before the request goes out.
 * Every other query param (the search value and friends) is kept verbatim.
 * The original's settings description becomes a read-only notice on the
 * plugin's settings page.
 *
 * Limitations:
 * - The fix happens on the wire, not in the client's internal search state, so
 *   the search bar itself can still hold an offset past the cap; that is the
 *   same "reload the search bar" caveat the original already documents.
 * - The original's else branch (offset -= 5000) is dead code: offset > 5000 is
 *   always greater than 0, so the original always lands on offset 0. It is
 *   kept verbatim for faithfulness.
 * - A search request with no offset param has nothing to fix and passes
 *   through unchanged. When the fix fires but the request carries no
 *   sort_order param, the port adds sort_order=asc, mirroring the original's
 *   assignment to an undefined sort_order.
 * - No DOM: the plugin has no styles or component surfaces to port beyond the
 *   settings notice, and there is no counterpart for the internal store patch.
 */
(() => {
    "use strict";

    // The original settingsAboutComponent text, kept as read-only settings text.
    phoenix.settings.define({
        about: {
            type: "notice",
            title: "About this fix",
            description:
                "This fix isn't perfect, so you may have to reload the search bar to fix issues. " +
                "Discord only allows a max offset of 5000 (this is what causes the magnifying glass error). " +
                "This means that you can only see precisely 5000 messages into the past, and 5000 messages " +
                "into the future (when sorting by old). This plugin just jumps to the opposite sorting method " +
                "to try get around Discord's restriction, but if there is a large search result, and you try " +
                "to view a message that is unobtainable with both methods of sorting, the plugin will simply " +
                "show offset 0 (either newest or oldest message depending on the sorting method)."
        }
    });

    // The original plugin's main(query), verbatim: past offset 5000 the sort
    // order flips and the offset re-anchors. The inner test (offset > 0) is
    // always true once offset > 5000, so the original always lands on 0; the
    // subtraction branch is unreachable but kept as written.
    function fixQuery(query) {
        if (query.offset > 5000) {
            query.sort_order = query.sort_order === "asc" ? "desc" : "asc";

            if (query.offset > 5000 - 5000) {
                query.offset = 0;
            } else {
                query.offset -= 5000;
            }
        }
    }

    // Applies the transform to one intercepted search request. Returns the
    // rewritten path, or nothing to let the request pass through unchanged.
    function rewriteSearchRequest(req) {
        try {
            if (!req || typeof req.path !== "string") return;

            // Paging params live in the query string; no query, nothing to fix.
            const q = req.path.indexOf("?");
            if (q === -1) return;

            const head = req.path.slice(0, q);
            let offsetRaw = null;
            let sortOrderRaw = null;
            const untouched = [];

            // Manual param split: QuickJS here has no URLSearchParams. Only
            // offset and sort_order are touched; everything else is kept
            // verbatim so its encoding survives.
            for (const part of req.path.slice(q + 1).split("&")) {
                if (!part) continue;
                const eq = part.indexOf("=");
                const key = eq === -1 ? part : part.slice(0, eq);
                const value = eq === -1 ? "" : part.slice(eq + 1);
                if (key === "offset") offsetRaw = value;
                else if (key === "sort_order") sortOrderRaw = value;
                else untouched.push(part);
            }

            if (offsetRaw === null) return;

            const offset = Number(offsetRaw);
            if (!Number.isFinite(offset)) return;

            // sort_order stays null when the param is absent, exactly like the
            // store query's undefined, so fixQuery assigns it the same way.
            const query = { offset: offset, sort_order: sortOrderRaw };
            const beforeOffset = query.offset;
            const beforeSort = query.sort_order;
            fixQuery(query);

            if (query.offset === beforeOffset && query.sort_order === beforeSort) {
                return; // Under the cap: nothing changed.
            }

            const parts = untouched.slice();
            parts.push("sort_order=" + query.sort_order);
            parts.push("offset=" + query.offset);
            return { path: head + "?" + parts.join("&") };
        } catch (e) {
            return; // A bad payload must never crash the runtime.
        }
    }

    // Intercept every outgoing search call (guild and channel search both end
    // in "/messages/search"). The filter is checked in Rust, so non-matching
    // calls never enter JS.
    let removeInterceptor = null;
    if (phoenix.discord && typeof phoenix.discord.onRequest === "function") {
        removeInterceptor = phoenix.discord.onRequest(
            { pathIncludes: "/messages/search" },
            rewriteSearchRequest
        );
    }

    phoenix.onUnload(() => {
        if (typeof removeInterceptor === "function") {
            try { removeInterceptor(); } catch (e) {}
        }
    });
})();