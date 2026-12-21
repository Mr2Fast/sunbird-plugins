// @description Skips the slow onboarding delay - the server onboarding welcome cover shows instantly instead of waiting 3 seconds.
// @version 1.0.0
// @author Mr2Fast
// @permissions hooks
/*
 * NoOnboardingDelay port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: NoOnboardingDelay (the source records no version number) by Devs.nekohaxx.
 *
 * What it does: skips the slow and annoying onboarding delay. On the original
 * the onboarding welcome cover waits 3 seconds before it appears; this zeroes
 * that wait so onboarding shows right away.
 *
 * How it works: the original is a single webpack patch. It finds the module
 * carrying the ONBOARDING_COVER_WELCOME_SUBTITLE string (the onboarding cover
 * welcome step) and rewrites its "3e3" (3000 ms) delay literal to "0".
 *
 * This port mirrors that intent through Sunbird's raw view tree. It registers
 * persistent props patches that zero the delay-like props on the onboarding
 * overlay nodes (prefix matches on their accessibilityId: "onboarding",
 * "welcome", "cover"), so the welcome cover does not wait. It also watches
 * those nodes to record what the runtime actually hands it, so the guessed
 * matches can be verified against a real build. Every handler is guarded so a
 * bad payload cannot crash the runtime, and the patches are released on unload.
 *
 * Limitations:
 * - Sunbird's client is native: no DOM, no webpack bundle, no React. The
 *   original's source-literal patch (3e3 -> 0 inside the client's own bundle)
 *   has no direct counterpart: the delay lives in the client's own code, which
 *   plugin JS cannot edit. This port is a best-effort view-tree mapping, not a
 *   1:1 rewrite of the original patch.
 * - On desktop the raw view tree (onNode / find / node) is registered as a
 *   no-op shim, so the delay skip is inert there; on mobile the raw tree is
 *   real and the port may act on the overlay nodes.
 * - NodeInfo exposes no props, so the port cannot read which delay value the
 *   client actually uses. It zeroes guessed prop names (delay,
 *   animationDelay, transitionDelay) and cannot verify any of them applies.
 * - The reference documents no onboarding accessibilityId, so the prefix
 *   matches are guesses; a build that names the overlay differently will not
 *   be found and the delay stays.
 * - The original carries no settings, so the port defines none either.
 * - The source records no version number, so @version 1.0.0 here is the port's
 *   own version, not an inherited one.
 */
(() => {
    "use strict";

    const removers = [];

    // Wrap a handler so nothing a node hands us can crash the runtime.
    const guard = (fn) => {
        return (...args) => {
            try {
                return fn(...args);
            } catch (_) {
                // Swallow: a bad payload must not take the engine down.
            }
        };
    };

    // ---- DIAGNOSTIC STATE ----
    // The node matches and prop names are guesses (see Limitations), so the
    // port records what the runtime actually hands it: which prefixes matched
    // and the node shape. This lets the mapping be verified against a real
    // build instead of trusting the guesses.
    const diag = {
        version: "1.0.0",
        loadTs: Date.now(),
        matched: [],
        patched: [],
        errors: []
    };

    function persist() {
        try {
            phoenix.storage.set("diag", diag);
        } catch (_) {
            // Storage is best-effort; never let it throw into a handler.
        }
    }

    persist(); // load marker - proves the plugin ran and when.

    // The original's whole job is the 3e3 -> 0 literal rewrite. The closest
    // view-tree equivalent: zero every delay-like prop on the onboarding
    // nodes, so the welcome cover shows without the 3-second wait.
    const DELAY_PROPS = {
        delay: 0,
        animationDelay: 0,
        transitionDelay: 0
    };

    // Best-effort node matches. The reference documents no onboarding
    // accessibilityId, so these prefixes are guesses (see Limitations).
    const ONBOARDING_MATCHES = ["onboarding", "welcome", "cover"];

    // Register the delay-zeroing rules once. patchProps patches inside Rust's
    // UI batch rewriter, so a persistent rule zeroes the props on every
    // matching node it sees; onboarding overlays are created when they appear,
    // which is after this plugin loads, so future coverage is what matters.
    for (const prefix of ONBOARDING_MATCHES) {
        try {
            const handle = phoenix.ui.patchProps({ prefix }, DELAY_PROPS);
            if (handle) removers.push(handle);
            diag.patched.push(prefix);
        } catch (e) {
            // A match the build does not know is fine to record and move on.
            diag.errors.push(prefix + ": " + String((e && e.message) || e));
        }
    }
    persist();

    // Watch each onboarding node kind and record what the runtime hands us, so
    // the guessed prefixes/props can be checked against the real build.
    for (const prefix of ONBOARDING_MATCHES) {
        try {
            const handle = phoenix.ui.onNode({ prefix }, guard((node) => {
                if (diag.matched.length < 40) {
                    diag.matched.push({
                        prefix,
                        id: node && typeof node.id === "number" ? node.id : null,
                        kind: node && typeof node.kind === "string" ? node.kind : null,
                        accessibilityId: node && typeof node.accessibilityId === "string" ? node.accessibilityId : null
                    });
                    persist();
                }
            }));
            if (handle) removers.push(handle);
        } catch (_) {
            // onNode may be unavailable on some runtimes; degrade to a no-op.
        }
    }

    phoenix.onUnload(() => {
        persist();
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