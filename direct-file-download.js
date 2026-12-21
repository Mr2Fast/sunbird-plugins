// @description Directly download files from Discord instead of opening them in the browser
// @version 1.0.0
// @author Mr2Fast
// @permissions hooks

/*
 * DirectFileDownload port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: DirectFileDownload by imnotplayinginreallife (the source declares no version).
 * What it does: Makes Discord's attachment Download button and the preview-menu Download item
 *   save the file straight away instead of handing the link to a browser.
 * How it works: The original patches two React spots in Discord's web client - the attachment
 *   download button's link interceptor and the plaintext-preview overflow menu's Download action -
 *   so a click saves the file via Electron's `downloadURL` instead of opening a browser tab.
 *   This port listens for `press` view events on download controls through Phoenix's raw view
 *   tree, re-checks each URL against the original allow-list (https + cdn.discordapp.com or
 *   media.discordapp.net), then saves it through the Android host's Media module via the bridge
 *   when that module is present. Where no save primitive exists it falls back to opening the link
 *   in the default browser, which is the original plugin's own fallback path.
 * Limitations:
 *   - The original saves through Electron IPC (`e.sender.downloadURL`). Phoenix exposes no
 *     save-to-disk primitive to plugins: `phoenix.native` has no download call and `fetch` only
 *     exposes text bodies, so bytes cannot be written from JS. The bridge's Android `Media.save`
 *     is used when present; desktop Phoenix has no equivalent, so desktop falls back to the
 *     browser. This is the one behaviour that could not be fully ported.
 *   - The two React patches have no DOM/webpack counterpart here. The port intercepts the same
 *     controls through Phoenix view events instead, matching on the accessibility id, which is
 *     less exact than the original's string find-and-replace and may miss controls whose id
 *     Phoenix does not expose.
 *   - The original has no settings; none were added.
 */

(function () {
  "use strict";

  // The original native.ts allow-list: only these two hosts, and only https.
  var ALLOWED_HOSTS = ["cdn.discordapp.com", "media.discordapp.net"];

  // Mirrors native.ts saveAttachment's guard: https protocol + host in the allow-list.
  // Manual parsing on purpose - URLSearchParams is not available in this runtime.
  function isAllowedUrl(url) {
    if (typeof url !== "string" || url.length === 0) return false;
    if (url.slice(0, 8) !== "https://") return false;
    var rest = url.slice(8);
    var host = rest;
    var cut = rest.search(/[/?#]/);
    if (cut >= 0) host = rest.slice(0, cut);
    host = host.toLowerCase();
    var colon = host.indexOf(":");
    if (colon >= 0) host = host.slice(0, colon);
    for (var i = 0; i < ALLOWED_HOSTS.length; i++) {
      if (host === ALLOWED_HOSTS[i]) return true;
    }
    return false;
  }

  // Original fallback: when the native save is unavailable, open the link externally.
  // Phoenix's openUrl covers https/http/discord links; off-Discord hosts need `http`, but the
  // allow-list above is Discord's own CDN, so no extra token is required.
  function openInBrowser(url) {
    try {
      if (phoenix.ui && typeof phoenix.ui.openUrl === "function") {
        phoenix.ui.openUrl(url);
      }
    } catch (e) {
      // Never let a bad link crash the runtime.
    }
  }

  // Save the file directly. The Android host exposes a Media module through the bridge; when it
  // is present we ask it to save, otherwise we take the original's browser fallback.
  function saveAttachment(url) {
    var saved = false;
    try {
      if (phoenix.bridge && typeof phoenix.bridge.invoke === "function") {
        // Media module id 40, save method id 154 (Android host schema).
        saved = phoenix.bridge.invoke(40, 154, { url: url }) === true;
      }
    } catch (e) {
      saved = false;
    }
    if (saved) {
      try {
        phoenix.ui.toast("Saved " + url);
      } catch (e) {
        // Toast is cosmetic; ignore failures.
      }
      return;
    }
    openInBrowser(url);
  }

  // Decide whether a pressed node is a download control. Phoenix does not document a download
  // accessibility id, so match defensively on any id that names a download.
  function isDownloadControl(ev) {
    var id = ev && typeof ev.accessibilityId === "string" ? ev.accessibilityId : "";
    return id.toLowerCase().indexOf("download") >= 0;
  }

  // Pull the file URL out of the event. The payload shape is not documented, so try the common
  // keys and treat a bare string payload as the URL. Guard everything.
  function extractUrl(ev) {
    var payload = ev ? ev.payload : null;
    if (typeof payload === "string") return payload;
    if (payload && typeof payload === "object") {
      var keys = ["url", "downloadUrl", "downloadURL", "href", "link"];
      for (var i = 0; i < keys.length; i++) {
        var v = payload[keys[i]];
        if (typeof v === "string" && v.length > 0) return v;
      }
    }
    return null;
  }

  var removers = [];

  // Intercept download presses. With intercept: true, returning false passes the event back to
  // Phoenix so its own behaviour still runs for anything we do not handle.
  try {
    if (phoenix.ui && typeof phoenix.ui.onEvent === "function") {
      var remover = phoenix.ui.onEvent(
        "press",
        function (ev) {
          try {
            if (!isDownloadControl(ev)) return false;
            var url = extractUrl(ev);
            if (!url) return false;
            if (!isAllowedUrl(url)) {
              // Outside the original allow-list: let the original behaviour stand.
              return false;
            }
            saveAttachment(url);
            return true; // consumed
          } catch (e) {
            return false; // a bad payload must not consume or crash
          }
        },
        { intercept: true }
      );
      if (typeof remover === "function") removers.push(remover);
    }
  } catch (e) {
    // If the view tree is unavailable the port simply does nothing.
  }

  phoenix.onUnload(function () {
    for (var i = 0; i < removers.length; i++) {
      try {
        removers[i]();
      } catch (e) {
        // Ignore cleanup failures.
      }
    }
    removers.length = 0;
  });
})();