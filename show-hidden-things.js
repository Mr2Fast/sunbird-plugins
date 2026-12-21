// @description Displays various hidden & moderator-only things regardless of permissions.
// @version 1.0.0
// @author Mr2Fast
// @permissions gateway discord-read

/*
 * ShowHiddenThings port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: ShowHiddenThings by Devs.Dolfies (the source carries no version number).
 *
 * What it does:
 *   Shows the hidden and moderator-only things Discord keeps behind permissions:
 *   member timeout icons in chat, the invites-paused tooltip in the server list,
 *   and the member mod view context menu item in every server - including on
 *   yourself, which the original also unlocks.
 *
 * How it works:
 *   - Timeouts: watches MESSAGE_CREATE and MESSAGE_UPDATE (each carries the
 *     author's member object) plus GUILD_MEMBER_UPDATE when the build exposes it,
 *     caching each author's communication_disabled_until, then draws a clock icon
 *     next to timed-out authors with addMessageHeaderDecoration. An hourly sleep
 *     chain re-renders a row when its timeout expires, since QuickJS has no
 *     setTimeout.
 *   - Invites paused: reads each server's guild object over REST and adds an
 *     "Invites paused" row to its server-list tooltip with addServerTooltip when
 *     the guild's features include INVITES_DISABLED, regardless of your
 *     permissions (the original strips the MANAGE_GUILD gate the same way).
 *   - Mod view: adds a "Member Mod View" row to member menus with addMenuAction
 *     for every server. Pressing it fetches the member and the server's roles and
 *     shows a sheet with the highest role, role list, join date and timeout state.
 *
 * Limitations:
 *   - The original patches React components through webpack. Phoenix has no
 *     webpack API, so the port redraws equivalents instead of editing Discord's
 *     components; the exact original expressions stay as close as the API allows.
 *   - A plugin cannot open Discord's own mod-view panel, so the menu row shows a
 *     mod-view info sheet instead of the real panel.
 *   - The server tooltip row and the member menu row are Desktop-only and absent
 *     on runtimes from before them; each is guarded so a missing method just skips.
 *   - The invites-paused check depends on the guild object exposing the
 *     INVITES_DISABLED feature over REST; a server whose paused state the API
 *     does not report gets no row. The original's exact webpack expression is
 *     ambiguous (it forces the permission gate to true), so the port shows the row
 *     when the guild actually reports the feature.
 *   - The original's README also lists Server Discovery search-filter toggles
 *     that its code never implemented (only searchTerms mention them), so there
 *     is nothing to port there.
 *   - The original marks its settings restart-needed because its patches apply to
 *     Discord's own components; the port's decorations apply live instead.
 */

(() => {
  "use strict";

  const settings = phoenix.settings.define({
    showTimeouts: {
      type: "switch",
      title: "Show Timeouts",
      description: "Show member timeout icons in chat.",
      default: true,
      onChange() {
        refreshTimeoutIcons();
      },
    },
    showInvitesPaused: {
      type: "switch",
      title: "Show Invites Paused",
      description: "Show the invites paused tooltip in the server list.",
      default: true,
    },
    showModView: {
      type: "switch",
      title: "Show Mod View",
      description: "Show the member mod view context menu item in all servers.",
      default: true,
    },
  });

  // Timeout state per author: userId -> communication_disabled_until, or null.
  const timeouts = new Map();
  // Servers whose invites are paused: guildId -> boolean.
  const invitesPaused = new Map();
  // Servers whose paused state is currently being fetched.
  const pausedFetches = new Set();

  let headerDecoration = null;
  let serverTooltip = null;

  const cleanups = [];

  // A small filled clock, drawn in the color below on platforms that draw icons.
  const TIMEOUT_ICON =
    '<svg xmlns="http://www.w3.org/0000/svg" viewBox="0 0 24 24">' +
    '<path fill-rule="evenodd" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z"/>' +
    '<path d="M12.5 7H11v6l5.25 3.15.75-1.23-4.75-2.82z"/>' +
    "</svg>";
  const TIMEOUT_COLOR = 0xff949ba4;

  function safeUpdate(handle, id) {
    if (handle && typeof handle.update === "function" && id) {
      try {
        handle.update(id);
      } catch (e) {
        phoenix.log.debug("show-hidden-things: update failed", e);
      }
    }
  }

  function refreshTimeoutIcons() {
    timeouts.forEach((_, userId) => safeUpdate(headerDecoration, userId));
  }

  // Redraw a user's row once their timeout lapses, since the cached result would
  // otherwise keep showing it. phoenix.sleep caps at an hour, so chain it.
  function watchExpiry(userId, untilIso) {
    const until = Date.parse(untilIso);
    if (!Number.isFinite(until)) return;
    (async () => {
      let remaining = until - Date.now();
      while (remaining > 0) {
        await phoenix.sleep(Math.min(remaining, 3600000));
        remaining = until - Date.now();
      }
      safeUpdate(headerDecoration, userId);
    })().catch(() => {});
  }

  function noteTimeout(userId, until) {
    if (!userId) return;
    const next = until || null;
    if (timeouts.get(userId) === next) return;
    timeouts.set(userId, next);
    safeUpdate(headerDecoration, userId);
    if (next) watchExpiry(userId, next);
  }

  function renderTimeout(ctx) {
    if (!settings.showTimeouts) return null;
    const userId = ctx && ctx.userId;
    if (!userId) return null;
    const until = timeouts.get(userId);
    if (!until) return null;
    const t = Date.parse(until);
    if (!Number.isFinite(t) || Date.now() >= t) return null;
    return {
      text: "Timed out",
      icons: [{ svg: TIMEOUT_ICON, color: TIMEOUT_COLOR }],
    };
  }

  function renderInvitesPaused(ctx) {
    if (!settings.showInvitesPaused) return null;
    const guildId = ctx && ctx.guildId;
    if (!guildId) return null;
    const paused = invitesPaused.get(guildId);
    if (paused === undefined) {
      fetchPausedState(guildId);
      return null;
    }
    if (!paused) return null;
    return { text: "Invites paused", color: TIMEOUT_COLOR };
  }

  function fetchPausedState(guildId) {
    if (pausedFetches.has(guildId)) return;
    pausedFetches.add(guildId);
    Promise.resolve()
      .then(() => phoenix.discord.get("/guilds/" + encodeURIComponent(guildId)))
      .then((guild) => {
        const features = guild && Array.isArray(guild.features) ? guild.features : [];
        invitesPaused.set(guildId, features.indexOf("INVITES_DISABLED") !== -1);
        safeUpdate(serverTooltip, guildId);
      })
      .catch(() => {})
      .then(() => {
        pausedFetches.delete(guildId);
      });
  }

  function openModView(ctx) {
    const guildId = ctx && ctx.guildId;
    const userId = ctx && ctx.userId;
    if (!guildId || !userId) return;
    Promise.resolve()
      .then(async () => {
        const member = await phoenix.discord.get(
          "/guilds/" + encodeURIComponent(guildId) + "/members/" + encodeURIComponent(userId)
        );
        const lines = [];
        let name = "member";
        if (member) {
          if (member.nick) name = member.nick;
          else if (member.user && member.user.username) name = member.user.username;
        }
        let roleNames = [];
        let highestRole = null;
        if (member && Array.isArray(member.roles)) {
          try {
            const roles = await phoenix.discord.get("/guilds/" + encodeURIComponent(guildId) + "/roles");
            if (Array.isArray(roles)) {
              const owned = roles.filter((r) => r && member.roles.indexOf(r.id) !== -1);
              owned.sort((a, b) => (a.position || 0) - (b.position || 0));
              roleNames = owned.map((r) => r.name);
              const top = owned[owned.length - 1];
              if (top) highestRole = top.name;
            }
          } catch (e) {
            phoenix.log.debug("show-hidden-things: role fetch failed", e);
          }
        }
        lines.push("Highest role: " + (highestRole || "(not found)"));
        if (roleNames.length) lines.push("Roles: " + roleNames.join(", "));
        if (member && member.joined_at) lines.push("Joined: " + member.joined_at);
        if (member && member.communication_disabled_until) {
          const t = Date.parse(member.communication_disabled_until);
          lines.push(
            "Timeout: " + (Number.isFinite(t) && Date.now() < t ? "active until " + member.communication_disabled_until : "expired")
          );
        }
        if (phoenix.ui && phoenix.ui.showSheet) {
          phoenix.ui.showSheet({ title: "Mod View - " + name, text: lines.join("\n") }).catch(() => {});
        }
      })
      .catch((e) => {
        phoenix.log.debug("show-hidden-things: mod view failed", e);
      });
  }

  // --- timeout tracking -----------------------------------------------------
  if (phoenix.gateway) {
    if (phoenix.gateway.messageCreate) {
      phoenix.on(phoenix.gateway.messageCreate, (payload) => {
        try {
          if (!payload || !payload.author || !payload.author.id) return;
          const member = payload.member;
          if (member && "communication_disabled_until" in member) {
            noteTimeout(payload.author.id, member.communication_disabled_until);
          }
        } catch (e) {}
      });
    }
    if (phoenix.gateway.messageUpdate) {
      phoenix.on(phoenix.gateway.messageUpdate, (payload) => {
        try {
          if (!payload || !payload.author || !payload.author.id) return;
          const member = payload.member;
          if (member && "communication_disabled_until" in member) {
            noteTimeout(payload.author.id, member.communication_disabled_until);
          }
        } catch (e) {}
      });
    }
    // Member updates carry the authoritative timeout state, but the event can be
    // missing from a given build, so only hook it when it exists.
    if (phoenix.gateway.guildMemberUpdate) {
      phoenix.on(phoenix.gateway.guildMemberUpdate, (payload) => {
        try {
          const member = payload && payload.member;
          if (!member || !member.user || !member.user.id) return;
          noteTimeout(member.user.id, member.communication_disabled_until);
        } catch (e) {}
      });
    }
  }

  // --- decorations ----------------------------------------------------------
  if (phoenix.ui && phoenix.ui.addMessageHeaderDecoration) {
    try {
      const remove = phoenix.ui.addMessageHeaderDecoration({
        render(ctx) {
          try {
            return renderTimeout(ctx);
          } catch (e) {
            return null;
          }
        },
      });
      headerDecoration = remove;
      cleanups.push(remove);
    } catch (e) {}
  }

  if (phoenix.ui && phoenix.ui.addServerTooltip) {
    try {
      const remove = phoenix.ui.addServerTooltip({
        render(ctx) {
          try {
            return renderInvitesPaused(ctx);
          } catch (e) {
            return null;
          }
        },
      });
      serverTooltip = remove;
      cleanups.push(remove);
    } catch (e) {}
  }

  // --- mod view menu row -----------------------------------------------------
  if (phoenix.ui && phoenix.ui.addMenuAction) {
    try {
      const remove = phoenix.ui.addMenuAction({
        target: "user",
        label: "Member Mod View",
        visible(ctx) {
          // Every server, every member including yourself: the original strips the
          // elevated-permission check the same way.
          return !!settings.showModView && !!ctx && ctx.target === "user" && !!ctx.guildId && !!ctx.userId;
        },
        onPress(ctx) {
          try {
            openModView(ctx);
          } catch (e) {}
        },
      });
      cleanups.push(remove);
    } catch (e) {}
  }

  // --- account switch --------------------------------------------------------
  if (typeof phoenix.onAccountSwitch === "function") {
    try {
      phoenix.onAccountSwitch(() => {
        timeouts.clear();
        invitesPaused.clear();
        refreshTimeoutIcons();
      });
    } catch (e) {}
  }

  // --- cleanup ---------------------------------------------------------------
  phoenix.onUnload(() => {
    for (const remove of cleanups) {
      try {
        remove();
      } catch (e) {}
    }
    cleanups.length = 0;
    timeouts.clear();
    invitesPaused.clear();
    pausedFetches.clear();
    headerDecoration = null;
    serverTooltip = null;
  });

  try {
    if (phoenix.ui && phoenix.ui.notify) {
      phoenix.ui.notify({ title: "ShowHiddenThings", body: "Loaded." });
    }
  } catch (e) {}
})();