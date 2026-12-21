// @description Replaces the artist name with the song title on Spotify statuses, with an optional setting to show both.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway
/*
 * SpotifyTitleDisplay port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: SpotifyTitleDisplay v1.1.2 by Sewsho.
 *
 * What it does: Spotify statuses show the song title where the artist name
 * normally appears, and the optional Include Artist setting appends the
 * artist after the title, e.g. "Song Title — Artist".
 *
 * How it works: the original patches Discord's webpack render functions
 * (ActivityText/ActivityStatus) so the status line draws the song title
 * instead of the artist, leaving the activity data untouched. Phoenix has
 * no webpack or DOM, so the port hooks the gateway's presenceUpdate event
 * (plus ready, defensively) and rewrites every Spotify activity (type 2,
 * name "Spotify") before the client handles it: the display text is written
 * into the activity's artist field — the one the status line renders — while
 * the song title stays in the details field. The setting is read fresh from
 * phoenix.settings on every event.
 *
 * Limitations:
 * - The two webpack patches (the text swap and the v1.1.2 hover-tooltip fix)
 *   have no direct counterpart. Because the text is rewritten at the source,
 *   any truncation or tooltip the client draws carries the same text.
 * - If a build exposes no presenceUpdate hook point, nothing is rewritten;
 *   the plugin reports that with a notification instead of starting quietly,
 *   mirroring the original's failed-start toast.
 * - Presences that a build delivers some other way (e.g. rendered straight
 *   from a local cache instead of gateway events) are not rewritten.
 * - The BetterDiscord changelog modal is shown once as a Phoenix sheet on
 *   this port's first load; the original's entries are preserved verbatim.
 */
(() => {
    const settings = phoenix.settings.define({
        showArtist: {
            type: "switch",
            title: "Include Artist",
            description: 'Display the artist name after the song title, e.g. "Song Title — Artist".',
            default: false
        }
    });

    // Same activity check as the original: LISTENING (type 2) named "Spotify".
    function isSpotifyActivity(activity) {
        return !!activity && activity.type === 2 && activity.name === "Spotify";
    }

    // Same text rules as the original: the song title (details), optionally
    // followed by an em dash and the artist name (state). settings.showArtist
    // is read here on every call, so the setting is always current.
    function buildDisplayText(activity) {
        const title = activity.details;
        if (typeof title !== "string" || !title) return null;

        const artist = activity.state;
        if (settings.showArtist && typeof artist === "string" && artist) {
            return title + " \u2014 " + artist;
        }
        return title;
    }

    // Rewrite one Spotify activity's rendered status text. The display text
    // goes into the artist field the status line renders; the song title
    // stays in details, matching the original, which never touched the data.
    function rewriteActivity(activity) {
        if (!isSpotifyActivity(activity)) return false;

        const text = buildDisplayText(activity);
        if (!text || activity.state === text) return false;

        activity.state = text;
        return true;
    }

    function rewriteActivities(activities) {
        if (!Array.isArray(activities)) return 0;

        let changed = 0;
        for (const activity of activities) {
            try {
                if (rewriteActivity(activity)) changed += 1;
            } catch (_) {
                // A malformed activity must not crash the runtime.
            }
        }
        return changed;
    }

    // PRESENCE_UPDATE payloads vary by build: the activities can sit on the
    // payload itself, under a nested presence object, or (for bulk presence
    // lists) under presences. Check every shape defensively.
    function rewritePresencePayload(payload) {
        if (!payload || typeof payload !== "object") return 0;

        let changed = rewriteActivities(payload.activities);
        if (payload.presence && typeof payload.presence === "object") {
            changed += rewriteActivities(payload.presence.activities);
        }
        if (Array.isArray(payload.presences)) {
            for (const presence of payload.presences) {
                if (presence && typeof presence === "object") {
                    changed += rewriteActivities(presence.activities);
                }
            }
        }
        return changed;
    }

    const presenceSig = phoenix.gateway["presenceUpdate"];
    if (presenceSig) {
        phoenix.hook(presenceSig, {
            before(payload) {
                try {
                    rewritePresencePayload(payload);
                } catch (_) {
                    // A bad payload must not crash the runtime.
                }
            }
        });

        // Some builds carry initial presences in READY; rewrite any that are
        // there, and ignore the rest of the payload untouched.
        const readySig = phoenix.gateway["ready"];
        if (readySig) {
            phoenix.hook(readySig, {
                before(payload) {
                    try {
                        rewritePresencePayload(payload);
                    } catch (_) {
                        // A bad payload must not crash the runtime.
                    }
                }
            });
        }

        phoenix.log.info("SpotifyTitleDisplay v1.0.0 has started successfully.");
    } else {
        // Same failure report as the original's failed-start toast.
        phoenix.ui.notify({
            title: "SpotifyTitleDisplay",
            body: "Failed to start: this build has no presenceUpdate hook point. Check the console for error details.",
            durationMs: 5000
        });
        phoenix.log.error("SpotifyTitleDisplay: Could not find the presenceUpdate hook point.");
    }

    // The original's changelog, preserved verbatim, shown once on this port's
    // first load (the BetterDiscord changelog modal has no counterpart here).
    const CHANGELOG = [
        "Tooltip Fix | v1.1.2",
        "  - Hovering a cut-off Spotify status now shows the full song title in a tooltip.",
        "Maintenance Update | v1.1.1",
        "  - Improved startup error handling and notifications.",
        "Artist Update | v1.1.0",
        "  - Added an optional setting to show the artist name after the song title.",
        "Initial Release",
        "  - Shows song title instead of artist name in Spotify statuses."
    ];

    if (phoenix.storage.get("changelogVersion") !== "1.0.0") {
        phoenix.storage.set("changelogVersion", "1.0.0");

        const text = CHANGELOG.join("\n");
        if (phoenix.ui.showSheet) {
            const sheet = phoenix.ui.showSheet({ title: "SpotifyTitleDisplay v1.0.0", text });
            if (sheet && typeof sheet.catch === "function") sheet.catch(() => {});
        } else {
            phoenix.ui.notify({ title: "SpotifyTitleDisplay", body: text, durationMs: 8000 });
        }
    }

    // Hooks and settings go away on their own; nothing else was started.
    phoenix.onUnload(() => {
        phoenix.log.info("SpotifyTitleDisplay v1.0.0 has stopped successfully.");
    });
})();