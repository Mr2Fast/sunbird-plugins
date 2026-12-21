// @description Adds the channel-message search options Discord doesn't expose: includeNsfw, repliedToMessageId, repliedToUserId, mentionsRoleId, mentionEveryone, embedType, embedProvider, commandId, commandName and slop.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord
/*
 * BetterSearch port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: BetterSearch (Vencord plugin) by theo; the source records no
 * version number, so none is claimed here.
 *
 * What it does: lets you type ten extra search options into a channel's
 * message search that Discord does not normally offer - includeNsfw,
 * repliedToMessageId, repliedToUserId, mentionsRoleId, mentionEveryone,
 * embedType, embedProvider, commandId, commandName and slop - and gets them
 * onto the search API as their own query parameters.
 *
 * How it works: the original patched Discord's webpack search parser so its
 * FILTER/ANSWER rule table knew the ten custom filters; a token like
 * "includeNsfw:true" then resolved to the query key "include_nsfw" carrying
 * the parsed value. Phoenix has no component patching, so this port keeps the
 * original's filter table verbatim (keys, answer regexes, parsers and
 * autocompletions) and hooks outgoing search requests with
 * phoenix.discord.onRequest instead: every custom token sitting in a request's
 * query string is pulled out, parsed with the original parse rules (booleans
 * count as true only for the exact word "true" after trimming, ids must be
 * 17-20 digits, slop is 0-100, filter keys match case-insensitively), and
 * re-sent as its own parameter under the original snake_case query key. The
 * original's customRules and customAutocompleteEntries are reproduced by this
 * scanner, and its lastResolvedFilter two-step is folded into the token parse.
 * Untouched requests pass through byte for byte.
 *
 * Limitations:
 * - The search bar's autocomplete cannot be taught: the original appended the
 *   filters to Discord's React autocomplete list, and Phoenix has no
 *   component-patching API for it. The filters must be typed out; the
 *   autocompletion data stays on the filters but is unused.
 * - The port rewrites what the client puts on the wire. If this build's own
 *   search parser drops unknown tokens before the request leaves, they never
 *   reach the hook and nothing can be rewritten.
 * - A filter key with no valid answer after it (e.g. "slop:" alone) is left
 *   as typed text, the same as an unparsed token in the original.
 */
(() => {
    // ---- The original's filter table, verbatim ----
    function makeFilter(name, key, answerRegex, parse, getAutocompletions) {
        const filterKey = `${key}:`;
        return {
            filterType: `FILTER_${name}`,
            answerType: `ANSWER_${name}`,
            filterKey,
            queryKey: key.replace(/([A-Z])/g, "_$1").toLowerCase(),
            filterRegex: new RegExp(`^${filterKey}`, "i"),
            answerRegex,
            parse,
            getAutocompletions
        };
    }

    const parseTrimmed = token => token.getFullMatch().trim();
    const parseBoolean = token => token.getFullMatch().trim() === "true";
    const parseNumber = token => Number(token.getFullMatch().trim());

    const booleanAutocomplete = () => [{ text: "true" }, { text: "false" }];

    function wordAutocomplete(values) {
        return ({ query, maxResults }) =>
            values
                .filter(value => value.startsWith(query.toLowerCase()))
                .slice(0, maxResults)
                .map(text => ({ text }));
    }

    const BOOL_REGEX = /^\s*(true|false)/i;
    const WORD_REGEX = /^\s*[^\s]+/;
    const SLOP_REGEX = /^\s*(?:[0-9]|[1-9][0-9]|100)\b/; // 0-100
    const ID_REGEX = /^\s*\d{17,20}\b/;

    const customFilters = [
        makeFilter("INCLUDE_NSFW", "includeNsfw", BOOL_REGEX, parseBoolean, booleanAutocomplete),
        makeFilter("REPLIED_TO_MESSAGE_ID", "repliedToMessageId", ID_REGEX, parseTrimmed),
        makeFilter("REPLIED_TO_USER_ID", "repliedToUserId", ID_REGEX, parseTrimmed),
        makeFilter("MENTIONS_ROLE_ID", "mentionsRoleId", ID_REGEX, parseTrimmed),
        makeFilter("MENTION_EVERYONE", "mentionEveryone", BOOL_REGEX, parseBoolean, booleanAutocomplete),
        makeFilter("EMBED_TYPE", "embedType", WORD_REGEX, parseTrimmed,
            wordAutocomplete(["image", "video", "gif", "sound", "article"])),
        makeFilter("EMBED_PROVIDER", "embedProvider", WORD_REGEX, parseTrimmed),
        makeFilter("COMMAND_ID", "commandId", ID_REGEX, parseTrimmed),
        makeFilter("COMMAND_NAME", "commandName", WORD_REGEX, parseTrimmed),
        makeFilter("SLOP", "slop", SLOP_REGEX, parseNumber)
    ];

    // ---- Token scanner: stands in for the original's FILTER/ANSWER rules ----
    // Pulls one "key:answer" token out of a query value. The filter key matches
    // case-insensitively (the original's filterRegex carries the i flag) and must
    // sit at the start of the value or after whitespace, like a search-bar token.
    // The answer is whatever the filter's answerRegex takes, and the original
    // parse runs on it unchanged.
    function consumeToken(text, filter) {
        const key = filter.filterKey.toLowerCase();
        const lower = text.toLowerCase();
        let pos = 0;
        while (pos < lower.length) {
            const at = lower.indexOf(key, pos);
            if (at === -1) return null;
            const sep = at === 0 ? "" : text[at - 1];
            // A token starts at the value's beginning or after whitespace; query
            // strings may join words with "+", so that counts as a separator too.
            const atStart = at === 0 || sep === " " || sep === "+";
            if (atStart) {
                const answer = filter.answerRegex.exec(text.slice(at + key.length));
                if (answer) {
                    const answerText = answer[0];
                    const head = at === 0 ? "" : text.slice(0, at - 1);
                    const tail = text.slice(at + key.length + answerText.length);
                    const cleaned = (head + " " + tail).replace(/\s+/g, " ").trim();
                    return {
                        queryKey: filter.queryKey,
                        value: filter.parse({ getFullMatch: () => answerText }),
                        cleaned
                    };
                }
            }
            pos = at + 1;
        }
        return null;
    }

    // Removes every custom token a value carries, the way the original parser
    // walked a search string token by token.
    function rewriteValue(value) {
        const adds = [];
        let cleaned = value;
        let progress = true;
        while (progress) {
            progress = false;
            for (const filter of customFilters) {
                const found = consumeToken(cleaned, filter);
                if (found) {
                    cleaned = found.cleaned;
                    adds.push(found);
                    progress = true;
                }
            }
        }
        return { cleaned, adds };
    }

    function decodePart(part) {
        try { return decodeURIComponent(part); } catch (_) { return part; }
    }

    function encodeParam(key, value) {
        return encodeURIComponent(key) + "=" + encodeURIComponent(String(value));
    }

    // Pulls the custom tokens out of a search request's path and rebuilds it with
    // the parsed values under their query keys. Returns null when nothing changed,
    // so untouched requests pass through byte for byte.
    function rewriteSearchPath(path) {
        const q = path.indexOf("?");
        if (q === -1) return null;

        const kept = [];
        let changed = false;

        for (const rawPart of path.slice(q + 1).split("&")) {
            if (!rawPart) continue;
            const eq = rawPart.indexOf("=");
            const rawKey = eq === -1 ? rawPart : rawPart.slice(0, eq);
            const rawValue = eq === -1 ? "" : rawPart.slice(eq + 1);

            const result = rewriteValue(decodePart(rawValue));
            if (!result.adds.length) {
                kept.push(rawPart); // Untouched: keep it as it came.
                continue;
            }
            changed = true;
            // A param that held only custom tokens is dropped; the rest stays.
            if (result.cleaned) kept.push(encodeParam(decodePart(rawKey), result.cleaned));
            for (const add of result.adds) kept.push(encodeParam(add.queryKey, add.value));
        }

        if (!changed) return null;
        return path.slice(0, q) + "?" + kept.join("&");
    }

    // ---- Hook the search requests ----
    let removeHook = null;
    if (phoenix.discord && phoenix.discord.onRequest) {
        removeHook = phoenix.discord.onRequest(
            { pathIncludes: "/messages/search" },
            request => {
                try {
                    if (!request || typeof request.path !== "string") return;
                    const rewritten = rewriteSearchPath(request.path);
                    if (rewritten) return { path: rewritten };
                } catch (error) {
                    phoenix.log.error("better-search: search rewrite failed", error);
                }
            }
        );
    } else {
        phoenix.log.warn("better-search: discord request hooks are unavailable here");
    }

    phoenix.onUnload(() => {
        if (removeHook) {
            try { removeHook(); } catch (_) { /* already gone */ }
        }
    });
})();