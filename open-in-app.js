// @description Open links in their respective apps instead of your browser
// @version 1.0.0
// @author Mr2Fast
// @permissions http
/*
 * OpenInApp port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: OpenInApp by Ven and surgedevs (the source states no version).
 *
 * What it does: opens links to Spotify, Steam, Epic Games, Tidal, Apple Music
 * (iTunes), VRChat and Telegram in their desktop apps instead of the browser.
 * Each service gets its own switch, on by default, matching the original's
 * settings keys, defaults and meanings.
 *
 * How it works: phoenix.ui.onEvent("linkPress", ..., { intercept: true }) gets
 * the clicked URL, the original's seven replacement rules rewrite it to the
 * app's own protocol (spotify://, steam://openurl/, com.epicgames.launcher://,
 * tidal://, itunes://, vrcx://, tg://), phoenix.ui.openUrl opens it, and a
 * toast confirms. Settings are read fresh on every click. Returning true
 * consumes the click so Phoenix does not also open the browser; false lets it
 * through.
 *
 * Limitations:
 * - Phoenix delivers "linkPress" only on mobile. Desktop Phoenix's onEvent
 *   handles just "rowClick" and "rowDoubleTap", so on desktop the handler
 *   registers but never fires and links open in the browser as usual.
 * - The original resolves spotify.link and s.team shortlinks by following HEAD
 *   redirects, but phoenix.fetch answers with {status, ok, text(), json()} and
 *   exposes no headers and no final URL, so shortlinks cannot be resolved and
 *   fall through to the browser.
 * - The original's user-profile connected-account clicks (accountViewReplace)
 *   and its Spotify isProtocolRegistered() webpack patch have no Phoenix
 *   counterpart (no DOM or webpack, no profile-modal hook); both are left out.
 *   The rule fields are kept so the data stays faithful.
 */
(() => {
    const settings = phoenix.settings.define({
        spotify: {
            type: "switch",
            title: "Spotify",
            description: "Open Spotify links in the Spotify app",
            default: true
        },
        steam: {
            type: "switch",
            title: "Steam",
            description: "Open Steam links in the Steam app",
            default: true
        },
        epic: {
            type: "switch",
            title: "Epic Games",
            description: "Open Epic Games links in the Epic Games Launcher",
            default: true
        },
        tidal: {
            type: "switch",
            title: "Tidal",
            description: "Open Tidal links in the Tidal app",
            default: true
        },
        itunes: {
            type: "switch",
            title: "iTunes",
            description: "Open Apple Music links in the iTunes app",
            default: true
        },
        vrcx: {
            type: "switch",
            title: "VRChat",
            description: "Open VRChat links in the VRCX app",
            default: true
        },
        telegram: {
            type: "switch",
            title: "Telegram",
            description: "Open Telegram links in the Telegram app",
            default: true
        }
    });

    // The original's rules, verbatim: same regexes, same rewrites, same
    // descriptions. shortlinkMatch and accountViewReplace are kept for
    // fidelity but are not wired (see the limitations above).
    const UrlReplacementRules = {
        spotify: {
            match: /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(track|album|artist|playlist|user|episode|prerelease)\/(.+)(?:\?.+?)?$/,
            replace: (_, type, id) => `spotify://${type}/${id}`,
            description: "Open Spotify links in the Spotify app",
            shortlinkMatch: /^https:\/\/spotify\.link\/.+$/,
            accountViewReplace: userId => `spotify:user:${userId}`
        },
        steam: {
            match: /^https:\/\/(steamcommunity\.com|(?:help|store)\.steampowered\.com)\/.+$/,
            replace: match => `steam://openurl/${match}`,
            description: "Open Steam links in the Steam app",
            shortlinkMatch: /^https:\/\/s\.team\/.+$/,
            accountViewReplace: userId => `steam://openurl/https://steamcommunity.com/profiles/${userId}`
        },
        epic: {
            match: /^https:\/\/store\.epicgames\.com\/(.+)$/,
            replace: (_, id) => `com.epicgames.launcher://store/${id}`,
            description: "Open Epic Games links in the Epic Games Launcher"
        },
        tidal: {
            match: /^https:\/\/(?:listen\.)?tidal\.com\/(?:browse\/)?(track|album|artist|playlist|user|video|mix)\/([a-f0-9-]+).*/,
            replace: (_, type, id) => `tidal://${type}/${id}`,
            description: "Open Tidal links in the Tidal app"
        },
        itunes: {
            match: /^https:\/\/(?:geo\.)?music\.apple\.com\/([a-z]{2}\/)?(album|artist|playlist|song|curator)\/([^/?#]+)\/?([^/?#]+)?(?:\?.*)?(?:#.*)?$/,
            replace: (_, lang, type, name, id) => id ? `itunes://music.apple.com/us/${type}/${name}/${id}` : `itunes://music.apple.com/us/${type}/${name}`,
            displayName: "iTunes",
            description: "Open Apple Music links in the iTunes app"
        },
        vrcx: {
            match: /^https:\/\/vrchat\.com\/home\/(user|avatar|world|group)\/(.+)$/,
            replace: (_, type, id) => `vrcx://${type}/${id}`,
            description: "Open VRChat links in the VRCX app"
        },
        telegram: {
            match: /^https:\/\/t\.me\/([a-zA-Z0-9_]+)$/,
            replace: (_, username) => `tg://resolve?domain=${username}`,
            description: "Open Telegram links in the Telegram app"
        }
    };

    function toast(text) {
        // The original used showToast({ text, variant }); Phoenix's notify
        // carries its message in body, not text.
        if (phoenix.ui && phoenix.ui.notify) {
            phoenix.ui.notify({ title: "OpenInApp", body: text });
        } else if (phoenix.ui && phoenix.ui.toast) {
            phoenix.ui.toast(text);
        }
    }

    // Mirrors the original handleLink for the direct-link case. Settings are
    // read fresh each call. A match consumes the click (return true) so the
    // browser is not also opened; nothing matches returns false.
    function handleLink(url) {
        const keys = Object.keys(UrlReplacementRules);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const rule = UrlReplacementRules[key];
            if (!settings[key]) continue;
            if (rule.match.test(url)) {
                const newUrl = url.replace(rule.match, rule.replace);
                toast("Opened link in native app");
                phoenix.ui.openUrl(newUrl);
                return true;
            }
        }
        return false;
    }

    if (phoenix.ui && phoenix.ui.onEvent) {
        const removeEvent = phoenix.ui.onEvent("linkPress", ev => {
            try {
                const payload = ev && ev.payload;
                const url = payload && typeof payload === "object" ? payload.url : null;
                if (typeof url !== "string" || url.length === 0) return false;
                return handleLink(url);
            } catch (err) {
                return false;
            }
        }, { intercept: true });

        phoenix.onUnload(() => {
            try {
                removeEvent();
            } catch (err) {
                // Nothing left to clean up.
            }
        });
    }
})();