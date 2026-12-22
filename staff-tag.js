// @description Adds a Crown/Tag to Server Owners (or Admins/Management)
// @version 1.0.1
// @author Mr2Fast
// @permissions discord-read gateway

/*
 * StaffTag port for Sunbird/Phoenix — ported by Mr2Fast and Qwen4.
 * Original: StaffTag v1.7.4 by DevilBro.
 *
 * What it does: shows a Crown icon or a colored text tag next to users who own
 * the server, own a group DM / forum post / thread, or carry admin or management
 * permissions — in chat message headers, the member list, the voice user list,
 * user popouts and the user profile.
 *
 * How it works: for each decorated user it resolves the open channel, its guild
 * (owner_id) and the member's computed permissions over Discord's REST, decides
 * the tag type (owner / group owner / forum creator / thread creator / admin /
 * management) exactly like the original, then draws the tag with phoenix.ui
 * decorations: addMessageHeaderDecoration for chat, addMemberDecoration for the
 * member list, addProfileSection for the profile. Guild/channel/member/user data
 * is cached with a TTL and invalidated on gateway events.
 *
 * Limitations (un-portable or partial):
 * - Voice user list and user popouts have no Phoenix decoration hook, so the
 *   voiceList and userPopout settings have no visible effect here.
 * - The profile tag lands as a "Staff Tag" section at the end of the profile's
 *   main tab (addProfileSection), not inline next to the name.
 * - Discord's own "Server Owner"/"Group Owner" text labels can't be removed
 *   (no DOM), so they may still show alongside the tag.
 * - Bot Tag style renders the label as colored text; the original's filled
 *   background becomes the text color (Rendered has no background field).
 * - Crown tooltips ("Owner (Server, Roles)") can't be drawn (Rendered has no
 *   tooltip field); only the crown icon is shown.
 * - Guild/channel/member/user data is cached (TTL) and refreshed on gateway
 *   events, unlike the original's live stores, so it can lag briefly.
 * - addMemberDecoration / addMessageHeaderDecoration are absent on older
 *   runtimes; the plugin degrades gracefully (no tag) when they are missing.
 * - phoenix.here() is absent on older runtimes; without it the channel context
 *   can't be resolved and no tag is drawn.
 */
(() => {
    // ---- tag types (same numbering as the original) ----
    const userTypes = {
        NONE: 0,
        MANAGEMENT: 1,
        ADMIN: 2,
        FORUM_CREATOR: 3,
        THREAD_CREATOR: 3,
        GROUP_OWNER: 5,
        OWNER: 6
    };

    const labelMap = {
        [userTypes.NONE]: "",
        [userTypes.MANAGEMENT]: "management",
        [userTypes.ADMIN]: "admin",
        [userTypes.FORUM_CREATOR]: "forumCreator",
        [userTypes.THREAD_CREATOR]: "threadCreator",
        [userTypes.GROUP_OWNER]: "groupOwner",
        [userTypes.OWNER]: "owner"
    };

    // Default (placeholder) titles, matching the original customTitles defaults.
    const DEFAULT_TITLES = {
        owner: "Owner",
        groupOwner: "Group Owner",
        forumCreator: "Creator",
        threadCreator: "Creator",
        admin: "Admin",
        management: "Management"
    };

    // BDFDB's crown icon path (viewBox 0 0 16 16). The renderer fills it with
    // `color` regardless of the source fill.
    const CROWN_SVG =
        "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'>" +
        "<path fill='#ffffff' fill-rule='evenodd' clip-rule='evenodd' d='M13.6572 5.42868C13.8879 5.29002 14.1806 5.30402 14.3973 5.46468C14.6133 5.62602 14.7119 5.90068 14.6473 6.16202L13.3139 11.4954C13.2393 11.7927 12.9726 12.0007 12.6666 12.0007H3.33325C3.02725 12.0007 2.76058 11.792 2.68592 11.4954L1.35258 6.16202C1.28792 5.90068 1.38658 5.62602 1.60258 5.46468C1.81992 5.30468 2.11192 5.29068 2.34325 5.42868L5.13192 7.10202L7.44592 3.63068C7.46173 3.60697 7.48377 3.5913 7.50588 3.57559C7.5192 3.56612 7.53255 3.55663 7.54458 3.54535L6.90258 2.90268C6.77325 2.77335 6.77325 2.56068 6.90258 2.43135L7.76458 1.56935C7.89392 1.44002 8.10658 1.44002 8.23592 1.56935L9.09792 2.43135C9.22725 2.56068 9.22725 2.77335 9.09792 2.90268L8.45592 3.54535C8.46794 3.55686 8.48154 3.56651 8.49516 3.57618C8.51703 3.5917 8.53897 3.60727 8.55458 3.63068L10.8686 7.10202L13.6572 5.42868ZM2.66667 12.6673H13.3333V14.0007H2.66667V12.6673Z'/></svg>";

    // Permission bits (current Discord numbering), as BigInt.
    const PERM = {
        KICK_MEMBERS: 1n << 1n,
        BAN_MEMBERS: 1n << 2n,
        ADMINISTRATOR: 1n << 3n,
        MANAGE_CHANNELS: 1n << 4n,
        MANAGE_GUILD: 1n << 5n,
        MANAGE_MESSAGES: 1n << 13n,
        MUTE_MEMBERS: 1n << 22n,
        DEAFEN_MEMBERS: 1n << 23n,
        MOVE_MEMBERS: 1n << 24n,
        MANAGE_ROLES: 1n << 28n,
        MANAGE_EVENTS: 1n << 33n,
        MANAGE_THREADS: 1n << 34n
    };

    // Crown icon colors per tag type. OWNER / GROUP_OWNER keep the default color.
    const CROWN_COLORS = {
        [userTypes.ADMIN]: 0xffaaa9ad,       // #aaa9ad
        [userTypes.MANAGEMENT]: 0xff88540b,  // #88540b
        [userTypes.FORUM_CREATOR]: 0xff949ba4, // ~ var(--text-muted)
        [userTypes.THREAD_CREATOR]: 0xff949ba4
    };

    const DEFAULT_BLURPLE = 0x5865f2;

    // Cache lifetimes in ms.
    const GUILD_TTL = 300000;
    const CHANNEL_TTL = 120000;
    const MEMBER_TTL = 60000;
    const USER_TTL = 600000;

    // ---- localized labels (same set as the original setLabelsByLanguage) ----
    const LOCALES = {
        bg: { management: "Управление", creator: "Създател {{var0}}" },
        cs: { management: "Řízení", creator: "{{var0}} autor" },
        da: { management: "Ledelse", creator: "{{var0}} skaber" },
        de: { management: "Verwaltung", creator: "{{var0}}ersteller" },
        el: { management: "Διαχείριση", creator: "{{var0}} δημιουργός" },
        es: { management: "Administración", creator: "{{var0}} creador" },
        fi: { management: "Johto", creator: "{{var0}} luoja" },
        fr: { management: "La gestion", creator: "{{var0}} créateur" },
        hi: { management: "प्रबंधन", creator: "{{var0}} निर्माता" },
        hr: { management: "Upravljanje", creator: "{{var0}} kreator" },
        hu: { management: "Menedzsment", creator: "{{var0}} alkotója" },
        it: { management: "Gestione", creator: "{{var0}} creatore" },
        ja: { management: "管理", creator: "{{var0}}作成者" },
        ko: { management: "관리", creator: "{{var0}}창조자" },
        lt: { management: "Valdymas", creator: "{{var0}} kūrėjas" },
        nl: { management: "Beheer", creator: "{{var0}}maker" },
        no: { management: "Ledelse", creator: "{{var0}} skaper" },
        pl: { management: "Zarządzanie", creator: "{{var0}}twórca" },
        "pt-BR": { management: "Gestão", creator: "{{var0}} criador" },
        ro: { management: "Administrare", creator: "{{var0}} creator" },
        ru: { management: "Управление", creator: "Создатель {{var0}}" },
        sv: { management: "Ledelse", creator: "{{var0}} skapare" },
        th: { management: "การจัดการ", creator: "{{var0}}ผู้สร้าง" },
        tr: { management: "Yönetim", creator: "{{var0}}yaratıcı" },
        uk: { management: "Управління", creator: "Творець {{var0}}" },
        vi: { management: "Quản lý", creator: "Người tạo {{var0}}" },
        "zh-CN": { management: "管理", creator: "{{var0}} 创建者" },
        "zh-TW": { management: "管理", creator: "{{var0}} 建立者" },
        default: { management: "Management", creator: "{{var0}} Creator" }
    };

    // ---- caches ----
    const guildCache = new Map();   // guildId -> { at, data }
    const channelCache = new Map(); // channelId -> { at, data }
    const memberCache = new Map();  // "gid:uid" -> { at, data }
    const userCache = new Map();    // userId -> { at, data }
    const tagCache = new Map();     // "ctx:userId" -> Rendered | null
    const pending = new Set();      // keys currently being computed
    let meCached;                   // CurrentUser | null once resolved

    const removers = [];

    function refreshAll() {
        tagCache.clear();
        pending.clear();
        for (const rem of removers) {
            try { if (rem.update) rem.update(); } catch (e) {}
        }
    }

    // ---- settings (same names / defaults / meanings as the original) ----
    const settings = phoenix.settings.define({
        useCrown: { type: "switch", title: "Use Crown Icon", description: "Uses the Crown Icon instead of the Bot Tag Style", default: true, onChange: refreshAll },
        useRoleColor: { type: "switch", title: "Use Role Color", description: "Uses the Role Color instead of the default Blurple", default: true, onChange: refreshAll },
        useBlackFont: { type: "switch", title: "Use Black Font", description: "Uses black Font instead of darkening the Role Color on bright Colors", default: false, onChange: refreshAll },
        ignoreBots: { type: "switch", title: "Ignore Bots", description: "Doesn't add the Owner/Admin/Management Tag for Bots", default: false, onChange: refreshAll },
        ignoreMyself: { type: "switch", title: "Ignore Myself", description: "Doesn't add the Owner/Admin/Management Tag for yourself", default: false, onChange: refreshAll },

        owners: { type: "switch", title: "Server Owner Tag", description: "Tag for the server owner", default: true, onChange: refreshAll },
        groupOwners: { type: "switch", title: "Group Owner Tag", description: "Tag for group DM owners", default: true, onChange: refreshAll },
        threadCreators: { type: "switch", title: "Thread Creator Tag", description: "Tag for thread creators", default: true, onChange: refreshAll },
        forumCreators: { type: "switch", title: "Forum Creator Tag", description: "Tag for forum post creators", default: true, onChange: refreshAll },
        admins: { type: "switch", title: "Admin Tag (Admin Permissions)", description: "Tag for users with Administrator", default: true, onChange: refreshAll },
        managementG: { type: "switch", title: "Management Tag (Server Management)", description: "Tag via MANAGE_GUILD", default: true, onChange: refreshAll },
        managementC: { type: "switch", title: "Management Tag (Channel Management)", description: "Tag via MANAGE_CHANNELS", default: true, onChange: refreshAll },
        managementT: { type: "switch", title: "Management Tag (Threads Management)", description: "Tag via MANAGE_THREADS", default: true, onChange: refreshAll },
        managementE: { type: "switch", title: "Management Tag (Events Management)", description: "Tag via MANAGE_EVENTS", default: true, onChange: refreshAll },
        managementR: { type: "switch", title: "Management Tag (Role Management)", description: "Tag via MANAGE_ROLES", default: true, onChange: refreshAll },
        managementU: { type: "switch", title: "Management Tag (User Management 'Kick/Ban')", description: "Tag via KICK/BAN_MEMBERS", default: true, onChange: refreshAll },
        managementV: { type: "switch", title: "Management Tag (Voice Management 'Mute/Deafen/Move')", description: "Tag via MUTE/DEAFEN/MOVE_MEMBERS", default: true, onChange: refreshAll },
        managementM: { type: "switch", title: "Management Tag (Message Management)", description: "Tag via MANAGE_MESSAGES", default: true, onChange: refreshAll },

        chat: { type: "switch", title: "Messages", description: "Show the tag in chat message headers", default: true, onChange: refreshAll },
        memberList: { type: "switch", title: "Member List", description: "Show the tag in the member list", default: true, onChange: refreshAll },
        voiceList: { type: "switch", title: "Voice User List", description: "Show the tag in the voice user list (no Phoenix hook yet)", default: true, onChange: refreshAll },
        userPopout: { type: "switch", title: "User Popouts", description: "Show the tag in user popouts (no Phoenix hook yet)", default: true, onChange: refreshAll },
        userProfile: { type: "switch", title: "User Profile Modal", description: "Show the tag on the user profile", default: true, onChange: refreshAll },

        owner: { type: "text", title: "Server Owner Tags", description: "Custom text for the Owner tag. Empty uses the default \"Owner\".", default: "", onChange: refreshAll },
        groupOwner: { type: "text", title: "Group Owner Tags", description: "Custom text for the Group Owner tag. Empty uses the default \"Group Owner\".", default: "", onChange: refreshAll },
        forumCreator: { type: "text", title: "Forum Creator Tags", description: "Custom text for the Forum Creator tag. Empty uses the default \"Creator\".", default: "", onChange: refreshAll },
        threadCreator: { type: "text", title: "Thread Creator Tags", description: "Custom text for the Thread Creator tag. Empty uses the default \"Creator\".", default: "", onChange: refreshAll },
        admin: { type: "text", title: "Admin Tags", description: "Custom text for the Admin tag. Empty uses the default \"Admin\".", default: "", onChange: refreshAll },
        management: { type: "text", title: "Management Tags", description: "Custom text for the Management tag. Empty uses the default \"Management\".", default: "", onChange: refreshAll }
    });

    // ---- small helpers ----
    function now() { return Date.now(); }

    function fresh(entry, ttl) { return entry && (now() - entry.at) < ttl; }

    function seedUser(author) {
        if (!author || !author.id) return;
        if (!userCache.has(author.id)) {
            userCache.set(author.id, { at: now(), data: { id: author.id, bot: !!author.bot } });
        }
    }

    function capitalize(str) { return str ? str.charAt(0).toUpperCase() + str.slice(1) : str; }

    function can(perms, bit) {
        if (perms === null || perms === undefined) return false;
        return (perms & PERM.ADMINISTRATOR) !== 0n || (perms & bit) !== 0n;
    }

    function isBright(color) {
        const r = (color >> 16) & 0xff, g = (color >> 8) & 0xff, b = color & 0xff;
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;
    }

    function darken(color) {
        const r = (((color >> 16) & 0xff) * 0.7) | 0;
        const g = (((color >> 8) & 0xff) * 0.7) | 0;
        const b = ((color & 0xff) * 0.7) | 0;
        return (r << 16) | (g << 8) | b;
    }

    function argb(color) { return ((0xff << 24) | (color & 0xffffff)) >>> 0; }

    // ---- REST resolution (all reads) ----
    async function getMe() {
        if (meCached !== undefined) return meCached;
        try {
            const me = await phoenix.discord.me();
            if (me) meCached = me;
            return me;
        } catch (e) { return null; }
    }

    async function getUser(userId) {
        const hit = userCache.get(userId);
        if (fresh(hit, USER_TTL)) return hit.data;
        try {
            const res = await phoenix.discord.get("/users/" + userId);
            if (!res.ok) return null;
            const data = res.json();
            userCache.set(userId, { at: now(), data });
            return data;
        } catch (e) { return null; }
    }

    async function getChannel(channelId) {
        const hit = channelCache.get(channelId);
        if (fresh(hit, CHANNEL_TTL)) return hit.data;
        try {
            const res = await phoenix.discord.get("/channels/" + channelId);
            if (!res.ok) return null;
            const data = res.json();
            channelCache.set(channelId, { at: now(), data });
            return data;
        } catch (e) { return null; }
    }

    async function getGuild(guildId) {
        const hit = guildCache.get(guildId);
        if (fresh(hit, GUILD_TTL)) return hit.data;
        try {
            const res = await phoenix.discord.get("/guilds/" + guildId);
            if (!res.ok) return null;
            const data = res.json();
            guildCache.set(guildId, { at: now(), data });
            return data;
        } catch (e) { return null; }
    }

    async function getMember(guildId, userId) {
        const key = guildId + ":" + userId;
        const hit = memberCache.get(key);
        if (fresh(hit, MEMBER_TTL)) return hit.data;
        try {
            const res = await phoenix.discord.get("/guilds/" + guildId + "/members/" + userId);
            if (!res.ok) return null;
            const data = res.json();
            memberCache.set(key, { at: now(), data });
            return data;
        } catch (e) { return null; }
    }

    async function getMemberPermissions(guildId, userId) {
        const key = "perm:" + guildId + ":" + userId;
        const hit = memberCache.get(key);
        if (fresh(hit, MEMBER_TTL)) return hit.data;
        try {
            const res = await phoenix.discord.get("/guilds/" + guildId + "/permissions/member/" + userId);
            if (!res.ok) return null;
            const data = res.json();
            const perms = data && data.permissions !== undefined && data.permissions !== null
                ? BigInt(data.permissions) : null;
            memberCache.set(key, { at: now(), data: perms });
            return perms;
        } catch (e) { return null; }
    }

    async function isForumPost(channel) {
        if (!channel || !channel.parent_id) return false;
        const parent = await getChannel(channel.parent_id);
        return !!parent && parent.type === 15; // GUILD_FORUM
    }

    function isThread(channel) {
        return !!channel && (channel.type === 10 || channel.type === 11 || channel.type === 12);
    }

    // ---- label logic (mirrors the original) ----
    function labelsFor(locale) {
        if (locale) {
            const exact = LOCALES[locale];
            if (exact) return exact;
            const base = LOCALES[String(locale).split("-")[0]];
            if (base) return base;
        }
        return LOCALES.default;
    }

    function getLabelFallback(userType, labels) {
        switch (userType) {
            case userTypes.OWNER: return "Server Owner";
            case userTypes.GROUP_OWNER: return "Group Owner";
            case userTypes.FORUM_CREATOR: return "Original Poster";
            case userTypes.THREAD_CREATOR: return labels.creator.replace("{{var0}}", "Thread");
            case userTypes.ADMIN: return "Administrator";
            case userTypes.MANAGEMENT: return labels.management;
            default: return "";
        }
    }

    function getLabel(userType, fallback) {
        const type = labelMap[userType];
        if (!type) return fallback || "";
        const custom = settings[type];
        const placeholder = DEFAULT_TITLES[type];
        if (!fallback) return custom || placeholder;
        return custom && custom.toLowerCase() !== placeholder.toLowerCase() ? custom : fallback;
    }

    function getManagementLabel(perms) {
        return [
            settings.managementG && can(perms, PERM.MANAGE_GUILD) && "Server",
            settings.managementC && can(perms, PERM.MANAGE_CHANNELS) && "Channels",
            settings.managementT && can(perms, PERM.MANAGE_THREADS) && "Threads",
            settings.managementE && can(perms, PERM.MANAGE_EVENTS) && "Events",
            settings.managementR && can(perms, PERM.MANAGE_ROLES) && "Roles",
            settings.managementU && (can(perms, PERM.BAN_MEMBERS) || can(perms, PERM.KICK_MEMBERS)) && "Members",
            settings.managementV && (can(perms, PERM.MUTE_MEMBERS) || can(perms, PERM.DEAFEN_MEMBERS) || can(perms, PERM.MOVE_MEMBERS)) && "Voice & Video",
            settings.managementM && can(perms, PERM.MANAGE_MESSAGES) && "Messages"
        ].filter(n => n).map(capitalize).join(", ");
    }

    // ---- tag type detection (mirrors the original getUserType) ----
    async function detectUserType(user, channel, guild, perms) {
        if (settings.owners && guild && guild.owner_id === user.id) return userTypes.OWNER;
        if (settings.groupOwners && channel.owner_id === user.id && channel.type === 3) return userTypes.GROUP_OWNER;
        if (settings.forumCreators && channel.owner_id === user.id && (await isForumPost(channel))) return userTypes.FORUM_CREATOR;
        if (settings.threadCreators && channel.owner_id === user.id && isThread(channel) && !(await isForumPost(channel))) return userTypes.THREAD_CREATOR;
        if (settings.admins && can(perms, PERM.ADMINISTRATOR)) return userTypes.ADMIN;
        if (
            (settings.managementG && can(perms, PERM.MANAGE_GUILD)) ||
            (settings.managementC && can(perms, PERM.MANAGE_CHANNELS)) ||
            (settings.managementR && can(perms, PERM.MANAGE_ROLES)) ||
            (settings.managementU && (can(perms, PERM.BAN_MEMBERS) || can(perms, PERM.KICK_MEMBERS))) ||
            (settings.managementM && can(perms, PERM.MANAGE_MESSAGES))
        ) return userTypes.MANAGEMENT;
        return userTypes.NONE;
    }

    // Highest role color for the member, from the guild's role list.
    async function getMemberColor(guildId, userId, guild) {
        if (!guildId || !guild || !guild.roles) return null;
        const member = await getMember(guildId, userId);
        if (!member || !member.roles || !member.roles.length) return null;
        const byId = new Map();
        for (const r of guild.roles) byId.set(r.id, r);
        let best = null;
        for (const rid of member.roles) {
            const r = byId.get(rid);
            if (r && r.color) {
                if (!best || (r.position || 0) > (best.position || 0)) best = r;
            }
        }
        return best ? best.color : null;
    }

    // Build the Rendered tag for a user in a channel context.
    async function computeTag(userId, channelIdHint) {
        const user = await getUser(userId);
        if (!user) return null;

        const me = await getMe();
        if (settings.ignoreBots && user.bot) return null;
        if (settings.ignoreMyself && me && user.id === me.id) return null;

        const channelId = channelIdHint || (phoenix.here ? phoenix.here().channelId : null);
        if (!channelId) return null;

        const channel = await getChannel(channelId);
        if (!channel) return null;

        const guild = channel.guild_id ? await getGuild(channel.guild_id) : null;
        const perms = channel.guild_id ? await getMemberPermissions(channel.guild_id, user.id) : null;

        const userType = await detectUserType(user, channel, guild, perms);
        if (userType === userTypes.NONE) return null;

        const labels = labelsFor(me ? me.locale : "en");
        const fallbackLabel = getLabelFallback(userType, labels);
        const label = getLabel(userType, fallbackLabel);
        const labelExtra =
            userType === userTypes.FORUM_CREATOR ? "OP"
            : userType === userTypes.MANAGEMENT ? getManagementLabel(perms)
            : "";

        if (settings.useCrown) {
            const icon = { svg: CROWN_SVG };
            const color = CROWN_COLORS[userType];
            if (color !== undefined) icon.color = color;
            // Tooltip text (label + labelExtra) has no Rendered field; the icon carries it.
            return { icons: [icon], text: label };
        }

        // Bot Tag style: colored text (the original's filled background has no field).
        let rgb = null;
        if (settings.useRoleColor) rgb = await getMemberColor(channel.guild_id, user.id, guild);
        if (rgb === null || rgb === undefined) rgb = DEFAULT_BLURPLE;
        if (isBright(rgb)) rgb = settings.useBlackFont ? 0x000000 : darken(rgb);
        return { text: label, color: argb(rgb) };
    }

    async function computeAndCache(userId, channelIdHint) {
        const key = (channelIdHint || "?") + ":" + userId;
        let rendered = null;
        try { rendered = await computeTag(userId, channelIdHint); }
        catch (e) {
            rendered = null;
            try { phoenix.log.warn("[StaffTag] compute failed: " + (e && e.message ? e.message : String(e))); } catch (e2) {}
        }
        tagCache.set(key, rendered);
        pending.delete(key);
        for (const rem of removers) {
            try { if (rem.update) rem.update(userId); } catch (e) {}
        }
    }

    // Sync render used by the header/member decorations: read the cache, kick
    // the async compute when it is missing.
    function cachedTag(userId, channelIdHint) {
        const key = (channelIdHint || "?") + ":" + userId;
        if (tagCache.has(key)) return tagCache.get(key);
        if (!pending.has(key)) {
            pending.add(key);
            computeAndCache(userId, channelIdHint);
        }
        return null;
    }

    function openChannelId(ctxChannelId) {
        if (ctxChannelId) return ctxChannelId;
        if (phoenix.here) {
            const here = phoenix.here();
            if (here && here.channelId) return here.channelId;
        }
        return null;
    }

    // ---- register decorations ----
    // Chat: icon/text right after the author's name in message headers.
    if (settings.chat && phoenix.ui.addMessageHeaderDecoration) {
        removers.push(phoenix.ui.addMessageHeaderDecoration({
            render(ctx) {
                try { return cachedTag(ctx.userId, openChannelId(null)); }
                catch (e) { return null; }
            }
        }));
    }

    // Member list: text/icon after the name in the member list and DM list.
    if (settings.memberList && phoenix.ui.addMemberDecoration) {
        removers.push(phoenix.ui.addMemberDecoration({
            render(ctx) {
                try { return cachedTag(ctx.userId, openChannelId(null)); }
                catch (e) { return null; }
            }
        }));
    }

    // Profile: a section at the end of the profile's main tab carrying the tag.
    if (settings.userProfile && phoenix.ui.addProfileSection) {
        removers.push(phoenix.ui.addProfileSection({
            title: "Staff Tag",
            render: async (ctx) => {
                try {
                    if (!ctx.userId) return null;
                    return await computeTag(ctx.userId, openChannelId(ctx.channelId));
                } catch (e) { return null; }
            }
        }));
    }

    // ---- gateway: seed users, invalidate caches ----
    try {
        phoenix.on(phoenix.gateway.messageCreate, (msg) => {
            try { if (msg && msg.author) seedUser(msg.author); } catch (e) {}
        });
    } catch (e) {}

    try {
        phoenix.on(phoenix.gateway.guildCreate, (guild) => {
            try { if (guild && guild.id) guildCache.delete(guild.id); } catch (e) {}
            refreshAll();
        });
    } catch (e) {}

    // Best-effort listeners for guild/member updates (event name varies by build).
    function tryOn(names, handler) {
        for (const name of names) {
            const sig = phoenix.gateway[name];
            if (sig) {
                try { phoenix.on(sig, handler); } catch (e) {}
                return;
            }
        }
    }
    tryOn(["guildUpdate", "GUILD_UPDATE"], () => { guildCache.clear(); refreshAll(); });
    tryOn(["guildMemberUpdate", "GUILD_MEMBER_UPDATE"], () => { memberCache.clear(); refreshAll(); });

    // ---- teardown ----
    phoenix.onUnload(() => {
        for (const rem of removers) { try { rem(); } catch (e) {} }
        removers.length = 0;
        tagCache.clear();
        pending.clear();
        guildCache.clear();
        channelCache.clear();
        memberCache.clear();
        userCache.clear();
        meCached = undefined;
    });
})();