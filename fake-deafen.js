// @description Appear deafened or muted to others while still hearing and speaking (Desktop + Mobile)
// @version 2.1.1
// @author FakeDeafen (Sunbird Port)
// @permissions gateway discord hooks

"use strict";

// ---------------------------------------------------------------------------
// Platform & Icons
// ---------------------------------------------------------------------------

const IS_MOBILE = phoenix.platform === "android" || phoenix.platform === "ios";

// Exact incognito hat + glasses icon from hyyven/Vencord-FakeDeafen (Desktop SVG)
const ICON_OFF_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">' +
  '<rect x="6" y="8" width="20" height="4" rx="2" fill="currentColor"/>' +
  '<rect x="11" y="3" width="10" height="8" rx="3" fill="currentColor"/>' +
  '<circle cx="10" cy="21" r="4" stroke="currentColor" stroke-width="2" fill="none"/>' +
  '<circle cx="22" cy="21" r="4" stroke="currentColor" stroke-width="2" fill="none"/>' +
  '<path d="M14 21c1 1 3 1 4 0" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  "</svg>";

const ICON_ON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">' +
  '<rect x="6" y="8" width="20" height="4" rx="2" fill="currentColor"/>' +
  '<rect x="11" y="3" width="10" height="8" rx="3" fill="currentColor"/>' +
  '<line x1="7" y1="18" x2="13" y2="24" stroke="currentColor" stroke-width="2"/>' +
  '<line x1="13" y1="18" x2="7" y2="24" stroke="currentColor" stroke-width="2"/>' +
  '<line x1="19" y1="18" x2="25" y2="24" stroke="currentColor" stroke-width="2"/>' +
  '<line x1="25" y1="18" x2="19" y2="24" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M14 23c1-1 3-1 4 0" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  "</svg>";

// Guaranteed built-in Mana icons for Mobile Phoenix header button
const MOBILE_ICON_OFF = "res://ic_mana_puzzle_piece_plus";
const MOBILE_ICON_ON = "res://ic_mana_puzzle_piece_minus";
const INACTIVE_MOBILE_TINT = 0xffdbdee1; // visible on OLED black & dark themes

const ACTIVE_TINT = 0xffed4245; // #ed4245 (same red as hyyven/Vencord-FakeDeafen)

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** Whether Fake Deafen is currently active (persisted in phoenix.storage). */
let active = Boolean(phoenix.storage.get("enabled"));

/**
 * Voice session tracking so clicking the incognito button updates Discord immediately:
 * null = unknown (e.g. plugin loaded mid-call), true = in VC, false = not in VC.
 */
let currentUserId = null;
let inVoice = null;
let localSelfDeaf = false;
let refreshing = false;

/** @type {Phoenix.ButtonRemover | null} */
let accountButton = null;

/** @type {Phoenix.ButtonRemover | null} */
let headerButton = null;

/** @type {Phoenix.Remover | null} */
let shortcutRemover = null;

/** @type {Array<Phoenix.Remover>} */
const removers = [];

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const settings = phoenix.settings.define({
  fakeDeafen: {
    type: "switch",
    title: "Fake Deafen",
    description: "Send self_deaf = true to Discord while keeping your local audio on.",
    default: true,
  },
  fakeMute: {
    type: "switch",
    title: "Fake Mute",
    description: "Send self_mute = true to Discord while keeping your mic active.",
    default: true,
  },
  showAccountButton: {
    type: "switch",
    title: "Show account bar button (Desktop)",
    description: "Add the incognito toggle button next to Mute/Deafen in the bottom-left account bar.",
    default: !IS_MOBILE,
    onChange() {
      syncAccountButton();
    },
  },
  showHeaderButton: {
    type: "switch",
    title: "Show chat header button (Mobile)",
    description: "Add a quick Fake Deafen toggle button in the chat header (recommended on Android/iOS).",
    default: IS_MOBILE,
    onChange() {
      syncHeaderButton();
    },
  },
  enableKeybind: {
    type: "switch",
    title: "Enable Ctrl+Shift+Q keybind (Desktop)",
    description: "Toggle Fake Deafen with Ctrl+Shift+Q while Discord is focused.",
    default: true,
    onChange() {
      syncShortcut();
    },
  },
  toggleNow: {
    type: "button",
    title: "Toggle Fake Deafen",
    description: "Turn Fake Deafen on or off.",
    onPress() {
      toggleFakeDeafen();
    },
  },
});

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

function accountButtonState() {
  return {
    icon: active ? ICON_ON_SVG : ICON_OFF_SVG,
    label: active ? "Disable Fake Deafen" : "Enable Fake Deafen",
    tint: active ? ACTIVE_TINT : null,
  };
}

function headerButtonState() {
  return {
    icon: active ? MOBILE_ICON_ON : MOBILE_ICON_OFF,
    label: active ? "Disable Fake Deafen" : "Enable Fake Deafen",
    tint: active ? ACTIVE_TINT : INACTIVE_MOBILE_TINT,
  };
}

function updateButtons() {
  if (accountButton) {
    try {
      accountButton.update(accountButtonState());
    } catch {
      // ignore
    }
  }
  if (headerButton) {
    try {
      headerButton.update(headerButtonState());
    } catch {
      // ignore
    }
  }
}

async function refreshVoiceState() {
  if (IS_MOBILE || refreshing || inVoice === false || localSelfDeaf) return false;

  const hasVoiceApi = typeof phoenix.discord?.voice === "function";
  const hasCommandApi = typeof phoenix.discord?.command === "function";
  if (!hasVoiceApi && !hasCommandApi) return false;

  refreshing = true;
  try {
    if (hasVoiceApi) {
      await phoenix.discord.voice("toggleMute");
      await phoenix.sleep(80);
      await phoenix.discord.voice("toggleMute");
      return true;
    }
    await phoenix.discord.command("toggle_self_mute");
    await phoenix.sleep(80);
    await phoenix.discord.command("toggle_self_mute");
    return true;
  } catch (err) {
    phoenix.log.debug("refreshVoiceState failed:", String(err));
    return false;
  } finally {
    refreshing = false;
  }
}

function toggleFakeDeafen() {
  if (refreshing) return;
  active = !active;
  try {
    phoenix.storage.set("enabled", active);
  } catch {
    // ignore
  }
  updateButtons();
  refreshVoiceState().then((refreshed) => {
    if (refreshed) {
      phoenix.ui.toast(active ? "Fake Deafen ON" : "Fake Deafen OFF");
    } else if (IS_MOBILE) {
      phoenix.ui.toast(
        active
          ? "Fake Deafen ON — join a VC or tap Mute/Unmute once to apply."
          : "Fake Deafen OFF — tap Mute/Unmute once to sync."
      );
    } else if (inVoice === false) {
      phoenix.ui.toast(
        active
          ? "Fake Deafen ON — will apply when you join a VC."
          : "Fake Deafen OFF"
      );
    } else {
      phoenix.ui.toast(
        active
          ? "Fake Deafen ON — tap Mute/Unmute once to apply."
          : "Fake Deafen OFF — tap Mute/Unmute once to sync."
      );
    }
  });
}

function syncAccountButton() {
  if (accountButton) {
    accountButton();
    accountButton = null;
  }
  if (IS_MOBILE || !settings.showAccountButton) return;
  if (typeof phoenix.ui.addAccountButton !== "function") return;

  const state = accountButtonState();
  accountButton = phoenix.ui.addAccountButton({
    icon: state.icon,
    label: state.label,
    tint: state.tint ?? undefined,
    onPress() {
      toggleFakeDeafen();
    },
  });
}

function syncHeaderButton() {
  if (headerButton) {
    headerButton();
    headerButton = null;
  }
  if (!settings.showHeaderButton) return;
  if (typeof phoenix.ui.addHeaderButton !== "function") return;

  const state = headerButtonState();
  headerButton = phoenix.ui.addHeaderButton({
    icon: state.icon,
    label: state.label,
    tint: state.tint ?? undefined,
    onPress() {
      toggleFakeDeafen();
    },
  });
}

function syncShortcut() {
  if (shortcutRemover) {
    shortcutRemover();
    shortcutRemover = null;
  }
  if (IS_MOBILE || !settings.enableKeybind) return;
  if (typeof phoenix.ui.addShortcut !== "function") return;
  shortcutRemover = phoenix.ui.addShortcut({
    key: "q",
    ctrl: true,
    shift: true,
    run() {
      toggleFakeDeafen();
    },
  });
}

// ---------------------------------------------------------------------------
// Gateway op 4 (VOICE_STATE_UPDATE) interceptor & voice presence tracking
// ---------------------------------------------------------------------------

phoenix.discord
  ?.me?.()
  .then((me) => {
    if (me?.id) currentUserId = String(me.id);
  })
  .catch(() => {});

if (phoenix.gateway.ready) {
  phoenix.on(phoenix.gateway.ready, (ready) => {
    if (ready?.user?.id) currentUserId = String(ready.user.id);
  });
}

if (phoenix.gateway.voiceStateUpdate) {
  phoenix.on(phoenix.gateway.voiceStateUpdate, (state) => {
    if (!state?.user_id || !currentUserId) return;
    if (String(state.user_id) !== currentUserId) return;
    inVoice = Boolean(state.channel_id);
  });
}

if (typeof phoenix.gateway?.onSend === "function") {
  removers.push(
    phoenix.gateway.onSend(4, (payload) => {
      if (!payload) return;
      inVoice = Boolean(payload.channel_id);
      localSelfDeaf = Boolean(payload.self_deaf);

      if (!active) return;
      if (!payload.channel_id) return; // never interfere with disconnecting

      if (settings.fakeDeafen) payload.self_deaf = true;
      if (settings.fakeMute) payload.self_mute = true;
      return payload;
    })
  );
} else {
  phoenix.log.warn("phoenix.gateway.onSend is unavailable on this build.");
}

// ---------------------------------------------------------------------------
// Slash command & lifecycle
// ---------------------------------------------------------------------------

removers.push(
  phoenix.commands.register({
    name: "fakedeafen",
    description: "Toggle Fake Deafen on or off",
    execute() {
      toggleFakeDeafen();
    },
  })
);

syncAccountButton();
syncHeaderButton();
syncShortcut();

phoenix.onUnload(() => {
  if (accountButton) {
    accountButton();
    accountButton = null;
  }
  if (headerButton) {
    headerButton();
    headerButton = null;
  }
  if (shortcutRemover) {
    shortcutRemover();
    shortcutRemover = null;
  }
  for (const remove of removers) {
    try {
      remove();
    } catch {
      // ignore
    }
  }
  removers.length = 0;
});
