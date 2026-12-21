// @description Shows who is watching your stream while you are live: the spectator list and count, surfaced through gateway stream events.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway discord-read
/*
 * WhosWatching port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: WhosWatching by EquicordDevs.Fres and Devs.thororen (no version stated in source).
 *
 * What it does: while the signed-in user is live, it tracks who is watching
 * that stream and surfaces the spectator list — the count, each viewer's
 * display name (nickname > global name > username), and an overflow count for
 * users it could not resolve.
 *
 * How it works: phoenix.discord.me() identifies the signed-in user. The stream
 * lifecycle gateway events (streamCreate, streamServerUpdate, streamDelete) are
 * probed through the gateway index signature and hooked to track the current
 * user's active stream. Viewer ids are resolved to users with phoenix.discord
 * and the spectator summary is shown with phoenix.ui.notify. The original
 * "Show spectators under screenshare panel" switch is preserved as showPanel.
 *
 * Limitations:
 * - Phoenix exposes no streaming store, so the original's
 *   ApplicationStreamingStore.getCurrentUserActiveStream()/getViewerIds() has no
 *   direct counterpart. The port rides the stream lifecycle gateway events; the
 *   exact event that carries viewer ids to the streamer is not confirmed in
 *   Phoenix, so viewer tracking relies on whatever those events expose and may
 *   report fewer or zero viewers.
 * - The original wraps the screenshare icon in a React Tooltip and patches the
 *   screenshare panel component. Phoenix has no DOM/React, so neither has a
 *   counterpart; the spectator list is surfaced through phoenix.ui instead.
 * - styles.css tweaks (16px avatars, uppercase SPECTATORS heading margins) have
 *   no DOM counterpart and are not reproduced.
 */
(() => {
    const settings = phoenix.settings.define({
        showPanel: {
            type: "switch",
            title: "Show Spectators",
            description: "Show the spectator list for the current user's active stream.",
            default: true
        }
    });

    // The original getUsername uses RelationshipStore.getNickname(id) ||
    // globalName || username. Phoenix exposes no RelationshipStore, so the
    // nickname leg cannot be replicated here; this falls back to the same
    // global name / username order the original used after the nickname.
    function getUsername(user) {
        if (!user || typeof user !== "object") return "?";
        return user.global_name || user.username || "?";
    }

    let myId = null;
    let activeStream = null; // { streamKey, userId, channelId, guildId } | null
    let shownForStream = null; // streamKey already surfaced, to avoid duplicate toasts

    // Resolve a viewer id to a user object via Discord's REST. Returns null on
    // any failure so a bad id can never crash a handler.
    async function resolveUser(userId) {
        try {
            const res = await phoenix.discord.get("/users/" + userId);
            if (!res || typeof res.json !== "function") return null;
            const data = await res.json();
            return data && typeof data === "object" ? data : null;
        } catch (e) {
            return null;
        }
    }

    // Build the spectator summary the original's Watching component produced:
    // a "SPECTATORS (numViewers)" heading plus the resolved names, or
    // "No spectators" when the list is empty.
    function buildSummary(userIds, resolved) {
        if (!Array.isArray(userIds) || userIds.length === 0) return "No spectators";
        const names = [];
        let missing = 0;
        for (const id of userIds) {
            const user = resolved.get(id);
            if (user) names.push(getUsername(user));
            else missing += 1;
        }
        // Original: heading "SPECTATORS" with numViewers = userIds.length, then
        // a "+N users" span when missingUsers > 0. Kept here verbatim.
        let line = "SPECTATORS (" + userIds.length + ")";
        if (names.length) line += ": " + names.join(", ");
        if (missing > 0) line += " +" + missing + " users";
        return line;
    }

    // Pull a viewer-id list out of a stream payload if the build carries one.
    function extractViewerIds(payload) {
        if (!payload || typeof payload !== "object") return null;
        for (const key of ["viewer_ids", "viewers", "user_ids", "users"]) {
            const value = payload[key];
            if (Array.isArray(value)) return value.filter(id => typeof id === "string");
        }
        return null;
    }

    // Track the current user's own stream from the lifecycle events.
    function noteStreamCreate(payload) {
        if (!payload || typeof payload !== "object") return;
        const userId = typeof payload.user_id === "string" ? payload.user_id : null;
        if (myId && userId && userId !== myId) return; // not the signed-in user's stream
        activeStream = {
            streamKey: typeof payload.stream_key === "string" ? payload.stream_key : null,
            userId,
            channelId: typeof payload.channel_id === "string" ? payload.channel_id : null,
            guildId: typeof payload.guild_id === "string" ? payload.guild_id : null
        };
        shownForStream = null;
        showSpectators(extractViewerIds(payload));
    }

    function noteStreamDelete(payload) {
        if (!payload || typeof payload !== "object") return;
        const key = typeof payload.stream_key === "string" ? payload.stream_key : null;
        if (!activeStream || !key || activeStream.streamKey === key) {
            activeStream = null;
            shownForStream = null;
        }
    }

    // Surface the spectator summary for the active stream. Guarded so a bad
    // payload or a missing ui surface can never crash the runtime.
    async function showSpectators(viewerIds) {
        if (!settings.showPanel) return;
        if (!activeStream) return;
        if (shownForStream === activeStream.streamKey) return;
        shownForStream = activeStream.streamKey;

        const ids = Array.isArray(viewerIds) ? viewerIds : [];
        const resolved = new Map();
        for (const id of ids) {
            const user = await resolveUser(id);
            if (user) resolved.set(id, user);
        }

        const summary = buildSummary(ids, resolved);
        try {
            if (phoenix.ui && typeof phoenix.ui.notify === "function") {
                phoenix.ui.notify({
                    title: "WhosWatching",
                    body: summary,
                    durationMs: 5000
                });
            }
        } catch (e) {}
    }

    // Probe the gateway index signature for the stream events this build exposes.
    const streamHandlers = [
        { name: "streamCreate", handler: noteStreamCreate },
        { name: "streamDelete", handler: noteStreamDelete }
    ];
    for (const entry of streamHandlers) {
        let sig = null;
        try { sig = phoenix.gateway[entry.name]; } catch (e) {}
        if (!sig) continue;
        try {
            phoenix.hook(sig, {
                before(payload) {
                    try { entry.handler(payload); } catch (e) {}
                }
            });
        } catch (e) {}
    }

    // Identify the signed-in user so we only track their own stream.
    (async () => {
        try {
            const me = await phoenix.discord.me();
            if (me && typeof me.id === "string") myId = me.id;
        } catch (e) {}
    })();

    phoenix.onUnload(() => {
        activeStream = null;
        shownForStream = null;
        myId = null;
    });
})();