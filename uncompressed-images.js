// @description Show uploaded images at their original lossless quality instead of Discord's compressed thumbnail proxies, by rewriting attachment and embed CDN URLs.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway discord
/*
 * Uncompressed Images port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: Uncompressed Images v4.00 by Knew
 * (https://github.com/Knewest/Uncompressed-Discord-Images).
 *
 * What it does: Discord displays attachments through a low-quality thumbnail
 * proxy (media.discordapp.net/attachments/... with format=webp). The port makes
 * the client draw the lossless uploaded version from cdn.discordapp.com instead,
 * which is exactly what the original did to every <img> in the DOM. Video
 * embeds are left untouched so their players stay intact.
 *
 * How it works: Sunbird has no DOM, so there is no HTMLImageElement prototype
 * to hijack. Instead the port rewrites the URL fields inside the data the client
 * renders from, using the original's own transformUrl rules: media.discordapp.net
 * becomes cdn.discordapp.com, the format parameter is dropped while every other
 * parameter stays intact, video extensions are skipped, and each URL is
 * transformed once through a cache Map so nothing is reprocessed. Gateway
 * messageCreate/messageUpdate before-hooks rewrite each incoming message payload,
 * phoenix.discord.onResponse rewrites REST history responses, and a bounded sweep
 * re-enqueues cached messages from phoenix.stores (the original's initialSweep
 * equivalent) so messages already in the cache get uncompressed too.
 *
 * Limitations:
 * - The original hijacked DOM prototypes (img src/srcset, setAttribute,
 *   getAttribute, document sweep). Phoenix draws natively with no DOM, so the
 *   port cannot intercept rendering itself; it rewrites payload URLs instead.
 *   Anything the client draws from outside message payloads (avatars, icons, or
 *   images fetched by other paths) is not covered.
 * - QuickJS has no URL constructor and no location, so the port uses the
 *   original's string-based fallback path as its main mechanism. It strips any
 *   format parameter, matching the original's searchParams.delete("format").
 * - srcset has no counterpart (no DOM). The video-extension guard is kept, so
 *   video URLs pass through unchanged like the original.
 * - The store sweep depends on Phoenix's cache holding a messages table with
 *   k/v columns; where that table is missing, only newly delivered or edited
 *   messages get uncompressed.
 * - The original had no settings, so the port defines none.
 */
(() => {
    "use strict";

    // Same URL cache as the original: each URL is transformed once, so no image
    // is processed repeatedly. The "__VIDEO__" marker marks skipped videos.
    const urlCache = new Map();
    const VIDEO_MARKER = "__VIDEO__";

    // Same video extension list as the original, so video embedding is not bricked.
    const VIDEO_EXTENSIONS = new Set([
        "mp4", "mov", "webm", "av1", "mkv", "avi", "wmv", "m4v"
    ]);

    function isVideoExtension(url) {
        try {
            // Cut query/fragment first, the way URL.pathname did.
            let path = String(url);
            const cut = path.search(/[?#]/);
            if (cut !== -1) path = path.slice(0, cut);
            const slash = path.lastIndexOf("/");
            const filename = (slash === -1 ? path : path.slice(slash + 1)).toLowerCase();
            const dot = filename.lastIndexOf(".");
            const ext = dot === -1 ? "" : filename.slice(dot + 1);
            return VIDEO_EXTENSIONS.has(ext);
        } catch (_) {
            return false;
        }
    }

    // The original's transformUrl: 'media.discordapp.net' becomes
    // 'cdn.discordapp.com', wiping the format parameter while keeping all the
    // other parameters intact.
    function transformUrl(raw) {
        if (!raw || typeof raw !== "string") return raw;
        if (raw.indexOf("media.discordapp.net") === -1 && raw.indexOf("/attachments/") === -1)
            return raw;

        // Video filter: never touch video embeds.
        if (isVideoExtension(raw)) {
            urlCache.set(raw, VIDEO_MARKER);
            return raw;
        }

        const cached = urlCache.get(raw);
        if (cached !== undefined) return cached;

        let out = raw;
        if (out.indexOf("media.discordapp.net/attachments/") !== -1) {
            out = out.replace("media.discordapp.net", "cdn.discordapp.com");
            // The original's main path deleted the format parameter outright
            // (searchParams.delete("format")); the fallback only stripped
            // format=webp. This strips any value, matching the main path.
            out = out.replace(/[?&]format=[^&]*/gi, "");
            out = out.replace("?&", "?").replace("&&", "&");
            out = out.replace(/[?&]$/, "");
        }

        urlCache.set(raw, out);
        return out;
    }

    // URL-bearing fields in message data: attachment url/proxy_url, embed media
    // url/proxy_url, component UnfurledMediaItem url/proxy_url and media_url.
    // This is the data-level counterpart of the original's src/srcset hijack.
    const URL_KEYS = new Set(["url", "proxy_url", "media_url"]);

    function rewriteUrls(value) {
        let changed = false;
        if (!value || typeof value !== "object") return false;

        const stack = [value];
        while (stack.length) {
            const current = stack.pop();
            if (!current || typeof current !== "object") continue;

            if (Array.isArray(current)) {
                for (const item of current) {
                    if (item && typeof item === "object") stack.push(item);
                }
                continue;
            }

            for (const key of Object.keys(current)) {
                const v = current[key];
                if (typeof v === "string" && URL_KEYS.has(key)) {
                    const transformed = transformUrl(v);
                    if (transformed !== v) {
                        current[key] = transformed;
                        changed = true;
                    }
                } else if (v && typeof v === "object") {
                    stack.push(v);
                }
            }
        }

        return changed;
    }

    // 1. Gateway: rewrite every incoming message before the client renders it.
    for (const event of ["messageCreate", "messageUpdate"]) {
        const sig = phoenix.gateway[event];
        if (!sig) continue;
        phoenix.hook(sig, {
            before(payload) {
                try {
                    rewriteUrls(payload);
                } catch (e) {
                    // A bad payload must never crash the runtime.
                }
            }
        });
    }

    // 2. REST: rewrite channel history responses so old messages are fixed too.
    try {
        phoenix.discord.onResponse({ method: "GET", pathIncludes: "/messages" }, response => {
            try {
                const data = response.json();
                if (data && rewriteUrls(data)) return { body: data };
            } catch (e) {}
        });
    } catch (e) {}

    // 3. Sweep: the original's initialSweep equivalent. Read cached messages from
    //    Phoenix's store, rewrite their URLs, and re-enqueue the changed ones so
    //    the client re-renders them uncompressed.
    (async () => {
        try {
            const tables = await phoenix.stores.sql(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            );
            const names = Array.isArray(tables)
                ? tables.map(row => String((row && row.name) || ""))
                : [];
            const target = names.find(name => /message/i.test(name) && /^[A-Za-z0-9_]+$/.test(name));
            if (!target) return;

            const rows = await phoenix.stores.sql(
                "SELECT k, CAST(v AS TEXT) AS v FROM " + target + " LIMIT 2000"
            );
            if (!Array.isArray(rows)) return;

            for (const row of rows) {
                try {
                    const message = JSON.parse(row.v);
                    if (!message || typeof message !== "object") continue;
                    if (!rewriteUrls(message)) continue;
                    if (message.id && message.channel_id) {
                        phoenix.enqueue(phoenix.gateway.messageUpdate, message);
                    }
                } catch (e) {
                    continue;
                }
            }
        } catch (e) {
            // No messages table in this build's cache; only newly delivered or
            // edited messages get uncompressed.
        }
    })();

    phoenix.onUnload(() => {
        // The original's stop() cleared its URL cache. Hooks and settings go away
        // on their own; nothing else was started.
        urlCache.clear();
    });
})();