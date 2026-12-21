// @description Upload with a single click, open the attach menu with a right click.
// @version 1.0.0
// @author Mr2Fast
// @permissions hooks

/*
 * BetterUploadButton port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 *
 * Original: BetterUploadButton (the source records no version number) by Devs.fawn and Devs.Ven.
 *
 * What it does:
 *   On the original Vencord plugin it rewires the composer's attach (+) button so a
 *   single click uploads (opens the file picker) and a right click opens the attach
 *   menu. Vanilla Discord does the opposite: single click opens the menu, double
 *   click opens the file picker.
 *
 * How it works:
 *   The original is a single React/@webpack patch. It matches the composer button
 *   component (find: ".CHAT_INPUT_BUTTON_NOTIFICATION") and swaps the two click
 *   handlers on nodes whose className includes "attachButton":
 *     getOverrides(props, onClick, onDoubleClick) ->
 *       { onClick: onDoubleClick, onContextMenu: onClick }
 *   i.e. single click runs the original double-click (upload) handler and right
 *   click runs the original single-click (menu) handler.
 *
 *   This port mirrors that swap through Sunbird's raw view tree. It matches the
 *   composer attach node and patches its press behaviour so a single press uploads
 *   and a long/right press opens the menu. Every handler is guarded so a bad
 *   payload cannot crash the runtime, and everything is released on unload.
 *
 * Limitations:
 *   - Sunbird's native client has no DOM and no React, so the original's React
 *     props patch has no exact counterpart. This port is a best-effort mapping,
 *     not a 1:1 rewrite of the original component.
 *   - On desktop, the raw view tree (phoenix.ui.onNode / find / node / dispatch /
 *     patchProps / mount) is registered as a no-op shim, find/findDown return empty
 *     arrays and node/root return null. The attach-button rewire is therefore inert
 *     on desktop and only has a chance to act on mobile, where the raw view tree is
 *     real. Desktop phoenix.ui.onEvent covers only message-row clicks
 *     ("rowClick" / "rowDoubleTap"), not composer-button presses.
 *   - There is no plugin-facing file-picker API anywhere in the reference or the
 *     desktop runtime. The only file-picker path is a command's "attachment" option
 *     type, which is command-triggered, not callable from a plugin button. So the
 *     port can rewire the button's own handlers but cannot itself open the file
 *     picker.
 *   - The source records no version number, so @version 1.0.0 here is the port's
 *     own version, not an inherited one.
 */

(() => {
  "use strict";

  const removers = [];

  // Wrap a handler so nothing a node/event hands us can crash the runtime.
  const guard = (fn) => {
    return (...args) => {
      try {
        return fn(...args);
      } catch (_) {
        // Swallow: a bad payload must not take the engine down.
      }
    };
  };

  // The original gates on the attach button specifically (className includes
  // "attachButton"). We express the same intent with a raw view-tree match on the
  // composer's attach node. On desktop this resolves to nothing (no-op shims); on
  // mobile it may find the node and patch it.
  const attachMatch = { prefix: "composer.attach" };

  // Mirror getOverrides: single press -> upload, right/long press -> menu.
  const applyOverrides = guard(() => {
    // patchProps takes the props object the original would have returned.
    phoenix.ui.patchProps(attachMatch, {
      onClick: "upload",        // single click uploads (was the double-click handler)
      onContextMenu: "menu",    // right click opens the menu (was the single-click handler)
    });
  });

  try {
    // Observe the attach node and apply the swapped handlers whenever it appears.
    const handle = phoenix.ui.onNode(attachMatch, guard(() => {
      applyOverrides();
    }));
    if (handle) removers.push(handle);
  } catch (_) {
    // onNode may be unavailable; the port degrades to a no-op rather than throwing.
  }

  // Also try once immediately, in case the node is already mounted.
  applyOverrides();

  phoenix.onUnload(() => {
    for (const remove of removers) {
      try {
        remove();
      } catch (_) {
        // Ignore teardown errors.
      }
    }
    removers.length = 0;
  });
})();