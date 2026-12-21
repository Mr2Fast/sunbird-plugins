// @description On-device transcriptions for voice messages powered by Whisper
// @version 1.0.0
// @author Mr2Fast
// @permissions native

/*
 * VoiceMessageTranscriber port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: VoiceMessageTranscriber by TheSun (Devs.TheSun) & tt (EquicordDevs.tt), a
 *   Vencord/Equicord plugin. The source declares no version; its own description is
 *   "On-device transcriptions for voice messages powered by Whisper".
 *
 * What it does:
 *   Transcribe and translate voice messages on-device with Whisper. A "Transcribe Voice
 *   Message" row in the message long-press menu appears only on messages carrying a
 *   voice-message attachment. You pick the audio language (Auto Detect + the 98 Whisper
 *   languages), then the task (Transcribe or Translate to English), and Whisper runs. The
 *   transcript shows in a sheet with Show/Hide Timestamps and Copy Text actions, or - with
 *   the "Embed Transcription" setting - directly under the voice message instead of a sheet.
 *
 * How it works:
 *   - phoenix.ui.addMessageAction adds the menu row; `visible` checks for a voice attachment.
 *   - The source's LanguageSelectionModal becomes two sequential phoenix.ui.choose sheets:
 *     "Audio Language" (Auto Detect + the 98 languages) and "Action" (Transcribe / Translate
 *     to English). The modal's Start button is implicit - picking the task starts the job.
 *   - The source's TranscriptionModal becomes phoenix.ui.showSheet: the transcript text with
 *     action rows (Show/Hide Timestamps, Copy Text, Retry, Close). The modal's live status
 *     lines become toasts while the job runs.
 *   - Embed mode draws the transcript under the message with phoenix.ui.addMessageAccessory,
 *     redrawing it via the remover's update(messageId) once a result arrives. Results live in
 *     memory for the session, matching the source's component-state behaviour.
 *   - The Whisper engine (transformers.js in a Web Worker on WebGPU/WASM) cannot run inside
 *     QuickJS - there is no Worker, no WebGPU, no WASM, no AudioContext, and phoenix.fetch
 *     exposes text only - so the engine is routed through phoenix.native: a whisper.cpp-backed
 *     library is loaded with phoenix.native.load(url, sha256) and called with the audio plus
 *     the model/GPU/quantization/language/task options.
 *   - Audio is fetched with phoenix.fetch from Discord's CDN (Discord hosts need no `http`);
 *     the bytes ride through text and are cached in phoenix.storage keyed by URL, keeping the
 *     source's "__sizes" bookkeeping and legacy "VoiceMessageTranscriber_" purge.
 *   - The settings (embed, maintainHorizontal, selectedModel, useGpu, quantized,
 *     deleteModalFiles) keep the source's names, descriptions and defaults; the legacy-model
 *     migration (Xenova/* -> onnx-community/*) runs on load, like the source's start().
 *
 * Limitations:
 *   - The Whisper engine needs a native library. Sunbird documents none, so
 *     NATIVE_WHISPER_URL / NATIVE_WHISPER_SHA256 ship empty; until they are filled, pressing
 *     the action reports that on-device transcription is unavailable. The engine knobs
 *     (model size, GPU, quantization) are passed to the native engine but have no effect
 *     without a library.
 *   - Audio decoding (AudioContext.decodeAudioData -> 16 kHz mono Float32) has no counterpart
 *     in QuickJS; the fetched bytes are handed to the native engine as text, so binary audio
 *     survives only as a lossy UTF-8 round trip (phoenix.fetch has no arrayBuffer).
 *   - The source renders per-model size hints next to each option (React, dependent on
 *     useGpu/quantized). phoenix's select has no render slot, so the option labels stay as-is.
 *   - maintainHorizontal is a CSS layout tweak with no DOM counterpart; the setting is kept
 *     but inert. The plugin's styles.css likewise has no DOM to style; the embed renders
 *     plain text.
 *   - The cache stores fetched voice audio rather than model artifacts; once a native library
 *     exists, the engine manages its own model caching.
 *   - The copy button's two-second "Copied!" feedback becomes a toast; clipboard writes use
 *     phoenix.ui.copy, which some desktop builds may not provide.
 */

(() => {
    "use strict";

    // ---- native engine wiring (the part QuickJS cannot do in pure JS) ----
    // Sunbird ships no on-device Whisper library. Point these at a whisper.cpp-backed build
    // to turn transcription on; the plugin reports clearly while they are empty.
    const NATIVE_WHISPER_URL = "";
    const NATIVE_WHISPER_SHA256 = "";

    let nativeLibrary = null;

    // ---- constants kept from the source ----
    const SIZES_KEY = "__sizes";
    const LEGACY_PREFIX = "VoiceMessageTranscriber_";

    const LEGACY_MODELS = {
        "Xenova/whisper-tiny": "onnx-community/whisper-tiny",
        "Xenova/whisper-base": "onnx-community/whisper-base",
        "Xenova/whisper-small": "onnx-community/whisper-small",
        "Xenova/whisper-medium": "onnx-community/whisper-large-v3-turbo"
    };

    // The 98 Whisper languages, verbatim from the source's utils/languages.ts.
    const LANGUAGES = {
        en: "english", zh: "chinese", de: "german", es: "spanish/castilian", ru: "russian",
        ko: "korean", fr: "french", ja: "japanese", pt: "portuguese", tr: "turkish",
        pl: "polish", ca: "catalan/valencian", nl: "dutch/flemish", ar: "arabic", sv: "swedish",
        it: "italian", id: "indonesian", fi: "finnish", vi: "vietnamese", he: "hebrew",
        uk: "ukrainian", el: "greek", ms: "malay", cs: "czech", ro: "romanian/moldavian/moldovan",
        da: "danish", hu: "hungarian", ta: "tamil", no: "norwegian", th: "thai", ur: "urdu",
        hr: "croatian", bg: "bulgarian", lt: "lithuanian", la: "latin", mi: "maori",
        ml: "malayalam", cy: "welsh", sk: "slovak", te: "telugu", fa: "persian", lv: "latvian",
        bn: "bengali", sr: "serbian", az: "azerbaijani", sl: "slovenian", kn: "kannada",
        et: "estonian", mk: "macedonian", br: "breton", eu: "basque", is: "icelandic",
        hy: "armenian", ne: "nepali", mn: "mongolian", bs: "bosnian", kk: "kazakh",
        sq: "albanian", sw: "swahili", gl: "galician", mr: "marathi", pa: "punjabi/panjabi",
        si: "sinhala/sinhalese", km: "khmer", sn: "shona", yo: "yoruba", so: "somali",
        af: "afrikaans", oc: "occitan", ka: "georgian", be: "belarusian", tg: "tajik",
        sd: "sindhi", gu: "gujarati", am: "amharic", yi: "yiddish", lo: "lao", uz: "uzbek",
        fo: "faroese", ht: "haitian creole/haitian", ps: "pashto/pushto", tk: "turkmen",
        nn: "nynorsk", mt: "maltese", sa: "sanskrit", lb: "luxembourgish/letzeburgesch",
        my: "myanmar/burmese", bo: "tibetan", tl: "tagalog", mg: "malagasy", as: "assamese",
        tt: "tatar", haw: "hawaiian", ln: "lingala", ha: "hausa", ba: "bashkir", jw: "javanese",
        su: "sundanese"
    };

    // ---- settings: the source's names, descriptions and defaults ----
    const settings = phoenix.settings.define({
        embed: {
            type: "switch",
            title: "Embed Transcription",
            description: "Display transcription directly in the voice message attachment instead of a modal.",
            default: false
        },
        maintainHorizontal: {
            type: "switch",
            title: "Maintain Horizontal Size",
            description: "Maintain horizontal size for the embedded transcription box and expand vertically.",
            default: false
        },
        selectedModel: {
            type: "select",
            title: "Model size",
            description: "Model size.",
            options: [
                { value: "onnx-community/whisper-tiny", label: "Tiny (Fastest, lowest accuracy)" },
                { value: "onnx-community/whisper-base", label: "Base (Recommended)" },
                { value: "onnx-community/whisper-small", label: "Small" },
                { value: "onnx-community/whisper-large-v3-turbo", label: "Large v3 Turbo (Best accuracy, GPU recommended)" }
            ],
            default: "onnx-community/whisper-base"
        },
        useGpu: {
            type: "switch",
            title: "Use GPU",
            description: "Run the model on your GPU (WebGPU) when supported. Much faster, and makes the larger models usable. Falls back to CPU if unavailable.",
            default: true
        },
        quantized: {
            type: "switch",
            title: "Quantized",
            description: "Use quantized models when running on CPU (smaller size, slight quality loss).",
            default: true
        },
        deleteModalFiles: {
            type: "button",
            title: "Delete all cached files",
            description: "Delete cached files from storage.",
            onPress() {
                const cleared = getCacheSize();
                clearCache();
                toast(`Cleared ${formatBytes(cleared)} of cached files.`);
            }
        }
    });

    function formatBytes(bytes) {
        const value = Number(bytes);
        if (!Number.isFinite(value) || value <= 0) return "0 B";
        const units = ["B", "KB", "MB", "GB"];
        let scaled = value;
        let unit = 0;
        while (scaled >= 1024 && unit < units.length - 1) {
            scaled /= 1024;
            unit += 1;
        }
        return `${scaled.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
    }

    // ---- legacy migration + cache purge (the source's start()) ----
    function migrateLegacyModel() {
        const current = settings.selectedModel;
        const migrated = LEGACY_MODELS[current];
        if (migrated) settings.selectedModel = migrated;
    }

    function deleteLegacyCache() {
        try {
            for (const key of phoenix.storage.keys()) {
                if (typeof key === "string" && key.startsWith(LEGACY_PREFIX)) {
                    phoenix.storage.delete(key);
                }
            }
        } catch (err) {
            // A bad store should not take the runtime down.
        }
    }

    // ---- cache: phoenix.storage with the source's key scheme ----
    function readSizes() {
        try {
            const sizes = phoenix.storage.get(SIZES_KEY);
            return sizes && typeof sizes === "object" ? sizes : {};
        } catch (err) {
            return {};
        }
    }

    function getCachedAudio(url) {
        try {
            const value = phoenix.storage.get(url);
            return typeof value === "string" ? value : null;
        } catch (err) {
            return null;
        }
    }

    function cacheAudio(url, text) {
        try {
            phoenix.storage.set(url, text);
            const sizes = readSizes();
            sizes[url] = text.length;
            phoenix.storage.set(SIZES_KEY, sizes);
        } catch (err) {
            // Caching is best-effort.
        }
    }

    function getCacheSize() {
        const sizes = readSizes();
        let total = 0;
        for (const key of Object.keys(sizes)) {
            const size = Number(sizes[key]);
            if (Number.isFinite(size)) total += size;
        }
        return total;
    }

    function clearCache() {
        try {
            for (const key of phoenix.storage.keys()) {
                phoenix.storage.delete(key);
            }
        } catch (err) {
            // A bad store should not take the runtime down.
        }
    }

    // ---- small helpers ----
    function toast(text) {
        try {
            phoenix.ui.toast(text);
        } catch (err) {
            // Feedback is optional.
        }
    }

    function notify(title, body) {
        try {
            phoenix.ui.notify({ title, body });
        } catch (err) {
            // Feedback is optional.
        }
    }

    function copyText(text) {
        try {
            if (phoenix.ui && typeof phoenix.ui.copy === "function") {
                phoenix.ui.copy(text);
                toast("Copied!");
            } else {
                toast("Copy is not available on this build.");
            }
        } catch (err) {
            toast("Copy failed.");
        }
    }

    // utils/misc.ts, verbatim behaviour.
    function formatTimestamp(seconds) {
        const value = Number(seconds);
        const safe = Number.isFinite(value) ? value : 0;
        const minutes = Math.floor(safe / 60);
        const secs = Math.floor(safe % 60);
        return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }

    function formatTranscript(result, showTimestamps) {
        if (!result || typeof result.text !== "string") return "";
        if (!showTimestamps) return result.text;
        const chunks = Array.isArray(result.chunks) ? result.chunks : [];
        return chunks
            .map(chunk => {
                const stamp = Array.isArray(chunk && chunk.timestamp) ? chunk.timestamp : [0, 0];
                const text = typeof (chunk && chunk.text) === "string" ? chunk.text : "";
                return `[${formatTimestamp(stamp[0])} - ${formatTimestamp(stamp[1])}] ${text}`;
            })
            .join("\n");
    }

    // A voice message is an audio attachment (content_type audio/*, or a waveform with a duration).
    function isVoiceAttachment(attachment) {
        if (!attachment || typeof attachment !== "object") return false;
        const contentType = typeof attachment.content_type === "string" ? attachment.content_type : "";
        if (contentType.indexOf("audio/") === 0) return true;
        return attachment.waveform != null && attachment.duration_secs != null;
    }

    function findVoiceAttachment(message) {
        if (!message || !Array.isArray(message.attachments)) return null;
        for (const attachment of message.attachments) {
            if (isVoiceAttachment(attachment)) return attachment;
        }
        return null;
    }

    // ---- engine: phoenix.native is the only place Whisper can run from QuickJS ----
    function engineUnavailableReason() {
        if (!phoenix.native) {
            return "phoenix.native is not available. Allow the native permission, then reload the plugin.";
        }
        if (!NATIVE_WHISPER_URL || !NATIVE_WHISPER_SHA256) {
            return "No on-device Whisper library is configured. Point NATIVE_WHISPER_URL and NATIVE_WHISPER_SHA256 at a whisper.cpp-backed build to enable transcription.";
        }
        return null;
    }

    async function ensureEngine() {
        const reason = engineUnavailableReason();
        if (reason) return { library: null, reason };
        if (nativeLibrary === null) {
            try {
                nativeLibrary = await phoenix.native.load(NATIVE_WHISPER_URL, NATIVE_WHISPER_SHA256);
            } catch (err) {
                return { library: null, reason: `Failed to load the Whisper library: ${String(err)}` };
            }
        }
        return { library: nativeLibrary, reason: null };
    }

    async function runWhisper(audioText, language, task) {
        const engine = await ensureEngine();
        if (!engine.library) return { error: engine.reason };

        const current = settings;
        const arg = JSON.stringify({
            audio: audioText,
            model: current.selectedModel,
            quantized: current.quantized,
            useGpu: current.useGpu,
            language: language && language !== "auto" ? language : null,
            task
        });

        let output;
        try {
            output = await phoenix.native.call(engine.library, "transcribe", arg);
        } catch (err) {
            return { error: `The native engine failed: ${String(err)}` };
        }
        if (output == null) return { error: "The native engine returned nothing." };

        try {
            const parsed = JSON.parse(output);
            if (!parsed || typeof parsed.text !== "string") {
                return { error: "The native engine returned an unexpected result." };
            }
            return parsed;
        } catch (err) {
            return { error: "The native engine returned unreadable output." };
        }
    }

    // ---- results: in-memory, matching the source's component-state behaviour ----
    const results = new Map();

    // ---- language + task picking (the source's LanguageSelectionModal) ----
    const languageValues = ["auto"];
    const languageLabels = ["Auto Detect"];
    for (const code of Object.keys(LANGUAGES)) {
        languageValues.push(code);
        languageLabels.push(LANGUAGES[code]);
    }
    const languageOptions = languageLabels.map(label => ({ label }));
    const taskOptions = [{ label: "Transcribe" }, { label: "Translate to English" }];

    async function pickLanguage() {
        const index = await phoenix.ui.choose({ title: "Audio Language", options: languageOptions });
        if (index < 0 || index >= languageValues.length) return null;
        return languageValues[index];
    }

    async function pickTask() {
        const index = await phoenix.ui.choose({ title: "Action", options: taskOptions });
        if (index < 0 || index > 1) return null;
        return index === 0 ? "transcribe" : "translate";
    }

    // ---- result + error sheets (the source's TranscriptionModal) ----
    async function showResult(result, task) {
        let showTimestamps = false;
        for (;;) {
            const title = task === "translate" ? "Voice Message Translation" : "Voice Message Transcription";
            const text = formatTranscript(result, showTimestamps);
            const index = await phoenix.ui.showSheet({
                title,
                text,
                options: [
                    { label: showTimestamps ? "Hide Timestamps" : "Show Timestamps" },
                    { label: "Copy Text" },
                    { label: "Retry" },
                    { label: "Close" }
                ]
            });
            if (index === 0) {
                showTimestamps = !showTimestamps;
                continue;
            }
            if (index === 1) {
                copyText(text);
                continue;
            }
            if (index === 2) return "retry";
            return "close";
        }
    }

    async function showError(message) {
        const index = await phoenix.ui.choose({
            title: "Voice Message Transcriber",
            message: `Transcription failed: ${message}`,
            options: [{ label: "Retry" }, { label: "Close" }]
        });
        return index === 0 ? "retry" : "close";
    }

    // ---- the transcription job (the source's VoiceMessageButton flow) ----
    async function runJob(attachment, language, task, messageId) {
        for (;;) {
            try {
                toast("Downloading audio...");
                let audioText = getCachedAudio(attachment.url);
                if (audioText == null) {
                    const response = await phoenix.fetch(attachment.url);
                    if (!response.ok) {
                        throw new Error(`Could not fetch the audio (HTTP ${response.status}).`);
                    }
                    audioText = await response.text();
                    cacheAudio(attachment.url, audioText);
                }

                toast("Transcribing...");
                const result = await runWhisper(audioText, language, task);
                if (result.error) throw new Error(result.error);

                results.set(messageId, result);
                if (accessoryRemover && typeof accessoryRemover.update === "function") {
                    try {
                        accessoryRemover.update(messageId);
                    } catch (err) {
                        // Redrawing the embed is best-effort.
                    }
                }

                const action = await showResult(result, task);
                if (action === "retry") continue;
                return;
            } catch (err) {
                const message = err && err.message ? err.message : String(err);
                const action = await showError(message);
                if (action === "retry") continue;
                return;
            }
        }
    }

    async function startTranscription(ctx) {
        try {
            const attachment = findVoiceAttachment(ctx.message);
            if (!attachment || typeof attachment.url !== "string") {
                notify("Voice Message Transcriber", "That message has no voice message to transcribe.");
                return;
            }

            const language = await pickLanguage();
            if (language == null) return;

            const task = await pickTask();
            if (task == null) return;

            await runJob(attachment, language, task, ctx.messageId);
        } catch (err) {
            const message = err && err.message ? err.message : String(err);
            notify("Voice Message Transcriber", message);
        }
    }

    // ---- embed mode: a line under the message, drawn from the in-memory result ----
    function renderEmbed(ctx) {
        try {
            const current = settings;
            if (!current.embed) return null;
            const attachment = findVoiceAttachment(ctx.message);
            if (!attachment) return null;
            const result = results.get(ctx.messageId);
            if (!result) return null;
            return formatTranscript(result, false);
        } catch (err) {
            return null;
        }
    }

    // ---- register ----
    migrateLegacyModel();
    deleteLegacyCache();

    const actionRemover = phoenix.ui.addMessageAction({
        label: "Transcribe Voice Message",
        visible(ctx) {
            try {
                return findVoiceAttachment(ctx.message) !== null;
            } catch (err) {
                return false;
            }
        },
        onPress(ctx) {
            void startTranscription(ctx);
        }
    });

    const accessoryRemover = phoenix.ui.addMessageAccessory({
        render(ctx) {
            return renderEmbed(ctx);
        }
    });

    // ---- cleanup ----
    phoenix.onUnload(() => {
        nativeLibrary = null;
        results.clear();
        try {
            actionRemover();
        } catch (err) {
            // Already gone.
        }
        try {
            accessoryRemover();
        } catch (err) {
            // Already gone.
        }
    });
})();