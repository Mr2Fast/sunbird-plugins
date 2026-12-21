// @description Shows roles and join dates in the Mutual Servers list.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord gateway
/*
 * BetterMutualServers port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: BetterMutualServers by EquicordDevs.Z1xus (Equicord, 2026; the
 * upstream ships no version string).
 *
 * What it does: shows the roles and join dates behind every Mutual Server on
 * a user's profile — when they joined each server, their first two roles
 * there, and a "+N" count for the roles past those two. Same facts, same
 * MAX_ROLES = 2 as the old plugin.
 *
 * How it works: the original patches Discord's React Mutual Servers rows and
 * reads UserProfileStore / GuildMemberStore / GuildRoleStore. Sunbird JS can't
 * reach those stores, so this port asks Discord directly instead:
 * GET /users/{user.id}/profile for the mutual guild list (the endpoint the
 * client itself is filled from), then per guild GET /guilds/{guild.id}/members/
 * {user.id} and GET /guilds/{guild.id}/roles. Roles are sorted highest
 * position first, the order getSortedRoles hands out. An onResponse hook also
 * remembers the client's own profile replies, so the mutual list survives even
 * when the direct fetch fails. The facts go into a "Mutual Servers" profile
 * tab; caches are dropped on gateway READY, the old plugin's CONNECTION_OPEN
 * reset, and on account switch. A diagnostic trail in phoenix.storage records
 * which source fed the tab, so the port can be checked on a real runtime.
 *
 * Limitations:
 * - The original enriches the native Mutual Servers rows in place. Sunbird has
 *   no DOM or webpack there, so the port shows its own profile tab instead and
 *   leaves the native list untouched.
 * - Role color dots (role.colorString) and the hover tooltip for hidden roles
 *   have no counterpart: roles render as plain names, and pressing an entry
 *   lists the hidden roles instead of hovering over "+N".
 * - moment's locale-aware "ll" date is hand-rolled as M/D/YYYY.
 * - The old plugin batches GUILD_MEMBERS_REQUEST and re-renders when the store
 *   fills; this port fetches once per profile open and caches, so a member
 *   that fails to load isn't retried until the next gateway READY.
 * - GET /users/{user.id}/profile is undocumented; if Discord changes it, the
 *   tab stays empty and the diag trail records what was seen.
 * - The original's CSS (muted text, ellipsised names) has no DOM counterpart.
 */
(() => {
    // Same constant as the old plugin.
    const MAX_ROLES = 2;

    // ---- CACHES ----
    // profileCache: userId -> mutual guild list.
    // memberCache: "guildId:userId" -> { joinedAt, roleIds }, the same dedupe
    // key the old plugin used for requestedMembers; failed loads are cached too,
    // mirroring its once-per-connection request dedupe.
    // roleCache: guildId -> roles sorted highest position first.
    let profileCache = new Map();
    let memberCache = new Map();
    let roleCache = new Map();

    function clearCaches() {
        profileCache.clear();
        memberCache.clear();
        roleCache.clear();
    }

    // ---- DIAGNOSTIC TRAIL ----
    const diag = {
        version: "1.0.0",
        loadTs: Date.now(),
        directHits: 0,
        directMisses: 0,
        clientHits: 0,
        source: null,
        lastProfileKeys: null,
        lastError: null
    };

    function persist() {
        try { phoenix.storage.set("diag", diag); } catch (e) {}
    }
    persist(); // load marker, like the old ports.

    // CONNECTION_OPEN's old reset: a fresh gateway means fresh data.
    const readySig = phoenix.gateway && phoenix.gateway.ready;
    if (readySig) {
        phoenix.on(readySig, () => {
            try { clearCaches(); } catch (e) {}
        });
    }

    // Desktop keeps every account connected and switching accounts changes who
    // the mutual servers belong to, so drop the caches there too.
    try {
        if (typeof phoenix.onAccountSwitch === "function") phoenix.onAccountSwitch(() => clearCaches());
    } catch (e) {}

    function guildList(value) {
        if (!Array.isArray(value)) return [];
        return value.filter(g => g && typeof g === "object" && typeof g.id === "string");
    }

    // The original reads UserProfileStore.getMutualGuilds, which the client
    // fills from its own GET /users/{user.id}/profile. Remember those replies
    // so the mutual list survives even when the direct fetch below fails.
    try {
        phoenix.discord.onResponse({ pathIncludes: "/profile" }, res => {
            try {
                if (res.method !== "GET" || res.status !== 200) return;
                const path = String(res.path || "").split("?")[0];
                const match = /^\/users\/(\d+)\/profile$/.exec(path);
                if (!match) return;
                const body = res.json();
                if (body && Array.isArray(body.guilds)) {
                    profileCache.set(match[1], guildList(body.guilds));
                    diag.clientHits += 1;
                    diag.lastProfileKeys = Object.keys(body).slice(0, 20);
                    persist();
                }
            } catch (e) {}
        });
    } catch (e) {}

    async function fetchMutualGuilds(userId) {
        const remembered = profileCache.get(userId);
        if (remembered) {
            diag.source = "client";
            persist();
            return remembered;
        }

        try {
            const res = await phoenix.discord.get("/users/" + userId + "/profile");
            if (res.ok) {
                const body = res.json();
                if (body && Array.isArray(body.guilds)) {
                    const guilds = guildList(body.guilds);
                    profileCache.set(userId, guilds);
                    diag.directHits += 1;
                    diag.lastProfileKeys = Object.keys(body).slice(0, 20);
                    diag.source = "direct";
                    persist();
                    return guilds;
                }
                diag.directMisses += 1;
                diag.lastError = "profile response had no guilds";
            } else {
                diag.directMisses += 1;
                diag.lastError = "GET /users/" + userId + "/profile -> " + res.status;
            }
        } catch (e) {
            diag.directMisses += 1;
            diag.lastError = String((e && e.message) || e);
        }

        // The client may still be loading the profile; wait for its reply to
        // arrive through the hook instead, up to ten seconds.
        for (let i = 0; i < 40; i++) {
            await phoenix.sleep(250);
            const later = profileCache.get(userId);
            if (later) {
                diag.source = "client";
                persist();
                return later;
            }
        }
        diag.source = "none";
        persist();
        return null;
    }

    async function fetchMember(guildId, userId) {
        const key = guildId + ":" + userId;
        if (memberCache.has(key)) return memberCache.get(key);
        try {
            const res = await phoenix.discord.get("/guilds/" + guildId + "/members/" + userId);
            if (!res.ok) {
                memberCache.set(key, null); // cached failure, like the old dedupe.
                return null;
            }
            const member = res.json();
            if (!member || typeof member !== "object") {
                memberCache.set(key, null);
                return null;
            }
            const info = {
                joinedAt: typeof member.joined_at === "string" ? member.joined_at : null,
                roleIds: Array.isArray(member.roles) ? member.roles : []
            };
            memberCache.set(key, info);
            return info;
        } catch (e) {
            memberCache.set(key, null);
            return null;
        }
    }

    async function fetchGuildRoles(guildId) {
        if (roleCache.has(guildId)) return roleCache.get(guildId);
        try {
            const res = await phoenix.discord.get("/guilds/" + guildId + "/roles");
            if (!res.ok) return null;
            const roles = res.json();
            if (!Array.isArray(roles)) return null;
            // Highest position first, the order getSortedRoles hands out.
            const sorted = roles
                .filter(r => r && typeof r === "object" && typeof r.id === "string")
                .sort((a, b) => (b.position || 0) - (a.position || 0));
            roleCache.set(guildId, sorted);
            return sorted;
        } catch (e) {
            return null;
        }
    }

    // moment(joinedAt).format("ll") is the locale's short date; without moment
    // this hand-rolls the M/D/YYYY shape.
    function shortDate(iso) {
        const date = new Date(iso);
        if (isNaN(date.getTime())) return "";
        return (date.getMonth() + 1) + "/" + date.getDate() + "/" + date.getFullYear();
    }

    // Vencord's humanFriendlyJoin: "1, 2 and 3".
    function humanFriendlyJoin(names) {
        if (names.length === 0) return "";
        if (names.length === 1) return names[0];
        let out = "";
        for (let i = 0; i < names.length; i++) {
            out += names[i];
            if (names.length - i > 2) out += ", ";
            else if (names.length - i > 1) out += " and ";
        }
        return out;
    }

    function notify(text) {
        try { phoenix.ui.notify({ title: "Mutual Servers", body: text }); } catch (e) {}
    }

    // One entry per mutual server: the server's name, when the user joined,
    // and their roles there — the same facts the old plugin put in each row.
    // No member, no entry, like the old plugin's null render.
    function buildEntry(guild, member, roles) {
        const owned = roles.filter(r => member.roleIds.indexOf(r.id) !== -1);
        const shown = owned.slice(0, MAX_ROLES);
        const hidden = owned.slice(MAX_ROLES);

        const parts = shown.map(role => role.name);
        if (hidden.length) parts.push("+" + hidden.length);

        const joined = member.joinedAt ? shortDate(member.joinedAt) : "";
        const entry = {
            type: "entry",
            title: typeof guild.name === "string" && guild.name ? guild.name : guild.id,
            text: parts.join(" ")
        };
        if (joined) entry.subtitle = "Joined " + joined;
        // The old plugin hid the extra role names in a hover tooltip; pressing
        // the entry lists them instead.
        if (hidden.length) {
            entry.onLongPress = () => notify(humanFriendlyJoin(hidden.map(role => role.name)));
        }
        return entry;
    }

    async function buildBlocks(userId) {
        const guilds = await fetchMutualGuilds(userId);
        if (!guilds || !guilds.length) return [];

        const results = await Promise.all(guilds.map(async guild => {
            const member = await fetchMember(guild.id, userId);
            if (!member) return null;
            const roles = await fetchGuildRoles(guild.id);
            return buildEntry(guild, member, roles || []);
        }));

        // Keep the mutual list's order.
        const blocks = [];
        for (const entry of results) if (entry) blocks.push(entry);
        return blocks;
    }

    // The old plugin enriched the native Mutual Servers rows; Sunbird has no
    // DOM there, so the facts go into a profile tab of their own.
    try {
        const remove = phoenix.ui.addProfileTab({
            title: "Mutual Servers",
            render(ctx) {
                const userId = ctx && ctx.userId;
                if (typeof userId !== "string" || !userId) return [];
                return buildBlocks(userId);
            }
        });
        phoenix.onUnload(() => {
            persist();
            try { remove(); } catch (e) {}
        });
    } catch (e) {
        phoenix.onUnload(() => {
            persist();
        });
    }
})();