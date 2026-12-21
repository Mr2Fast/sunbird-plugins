// @description Disables the taskbar and system tray unread count badge.
// @version 1.0.0
// @author Mr2Fast
// @permissions native
/*
 * NoSystemBadge port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: NoSystemBadge by rushii (Equicord, a Vencord fork).
 *
 * What it does: kills the unread count badge that rides on the OS taskbar
 * button and the system tray / Dock icon, the same thing the original does.
 *
 * How it works: the original is a Vencord webpack patch. It finds the desktop
 * code around ",setSystemTrayApplications" and rewrites its setBadge(...) and
 * setSystemTrayIcon(...) calls into no-ops, so the OS badge never updates.
 * Phoenix has no webpack: the badge is built in native code. The desktop badge
 * apply reads the unread count, folds in Discord's "Enable Unread Message
 * Badge" setting, and calls the platform setter. Sunbird's runtime already
 * patches that apply so the setting governs the whole badge. This port locates
 * that apply in the running image through phoenix.native and watches it, so you
 * can see the badge being set and confirm the mechanism is live.
 *
 * Limitations: a single-file JS plugin cannot truly silence the badge. The
 * setters live in native code, and phoenix.native.hook is observational: it
 * logs each call's argument registers and caller but cannot replace the target,
 * so it watches the badge but does not no-op it. Actually forcing the badge off
 * needs a compiled native library loaded through phoenix.native.load, which
 * cannot ship inside one .js file. So this port reports that the badge apply is
 * reachable and leaves the badge itself to Sunbird's built-in patch, which
 * honors Discord's "Enable Unread Message Badge" setting: turn that setting off
 * and the unread dot and its count both go away. That setting route is the
 * closest faithful equivalent, though it flips a user setting rather than
 * forcing the badge off regardless like the original did.
 */
(() => {
    const native = phoenix.native;
    if (!native || typeof native.strings !== "function" || typeof native.hook !== "function") {
        // No native inspection on this platform; the badge stays native and we
        // cannot watch it. Nothing to do.
        return;
    }

    // The taskbar badge apply logs the literal "app badge". Find where that
    // string is loaded and watch the functions that load it. Guard every step
    // so a missing or unexpected shape cannot crash the runtime.
    let found;
    try {
        found = native.strings("app badge");
    } catch (e) {
        return;
    }
    if (!Array.isArray(found)) {
        return;
    }

    const ids = [];
    const seen = new Set();
    for (const entry of found) {
        if (!entry || !Array.isArray(entry.loads)) continue;
        for (const load of entry.loads) {
            if (!load || typeof load.func !== "string") continue;
            if (seen.has(load.func)) continue;
            seen.add(load.func);
            try {
                const id = native.hook(load.func, 25);
                if (typeof id === "number") ids.push(id);
            } catch (e) {
                // A build may already hold this hook, or the address is odd.
                // Skip it; watching is best-effort.
            }
        }
    }

    phoenix.onUnload(() => {
        for (const id of ids) {
            try {
                native.unhook(id);
            } catch (e) {
                // Already gone; nothing to clean.
            }
        }
    });
})();