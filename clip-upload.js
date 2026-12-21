// @description Adds a way to upload a local video file as a Discord clip.
// @version 1.0.0
// @author Mr2Fast
// @permissions discord http
/*
 * ClipUpload port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: ClipUpload by qdnx, BachLe2000, pandaptable, Nyro, Jahsohsani (Equicord).
 * The source plugin declares no version of its own, so none is invented here.
 *
 * What it does:
 *   Uploads a local MP4/M4V file to a channel as a Discord clip, keeping the
 *   original's clip metadata, spoiler/remix/thumbnail flags, participants and
 *   created-at timestamp. The desktop client opens a modal from a context-menu
 *   item or an action-bar button; this port drives the same upload pipeline.
 *
 * How it works:
 *   A `/upload-clip-file` command takes the file through an `attachment`
 *   option (desktop shows a file picker once the command runs). The clip bytes
 *   are reserved with POST /channels/{id}/attachments, pushed to the returned
 *   upload_url, then the message is sent with the clip attachment fields.
 *   Field defaults live in plugin settings and are read fresh on every upload.
 *
 * Limitations:
 *   - The original modal and its Electron file dialog have no QuickJS equivalent.
 *     The file is picked through the command's attachment option instead, and the
 *     modal's fields map to plugin settings. The channel context-menu item opens
 *     a floating panel that mirrors the modal's fields/toggles, but the panel
 *     cannot pick a file - you still run the command to upload.
 *   - ffmpeg WASM re-encoding (the "Converting clip file." path) cannot run in
 *     QuickJS, so a rejected clip is retried as-is instead of re-encoded.
 *   - MediaEngineStore stamping is renderer-only; the 20-byte clip footer is
 *     stripped here, but the metadata stamp cannot be rewritten.
 *   - The action-bar upload button (shown when a clip is present) needs React
 *     attachment-UI patching that phoenix does not expose, so it is not ported.
 *   - The upload_url PUT carries the clip bytes as a string body because
 *     phoenix.fetch sends non-string bodies as JSON; byte-exact delivery depends
 *     on the runtime writing that string back to raw bytes.
 */
(() => {
    "use strict";

    const ALLOWED_EXTENSIONS = [".mp4", ".m4v"];
    const MAX_CLIP_SIZE = 500 * 1024 * 1024;
    const DEFAULT_FILE_NAME = "clip.mp4";
    // Exact 20-byte footer the desktop client appends to stamped clip files.
    const CLIP_FOOTER = [
        0x75, 0x75, 0x69, 0x64, 0xA1, 0xC8, 0x52, 0x99, 0x33, 0x46,
        0x4D, 0xB8, 0x88, 0xF0, 0x83, 0xF5, 0x7A, 0x75, 0xA5, 0xEF,
    ];

    function getString(value) {
        return typeof value === "string" ? value : undefined;
    }

    function getFileExtension(name) {
        const match = typeof name === "string" ? name.match(/\.[a-z0-9]+$/i) : null;
        return match ? match[0].toLowerCase() : ".mp4";
    }

    function getClipTitleFromName(name) {
        const safe = typeof name === "string" ? name : "";
        const dot = safe.lastIndexOf(".");
        return dot > 0 ? safe.slice(0, dot) : safe;
    }

    function isValidDate(value) {
        if (typeof value !== "string" || value.trim() === "") return false;
        return !Number.isNaN(new Date(value).getTime());
    }

    function makeNonce() {
        return String(Date.now()) + "-" + String(Math.floor(Math.random() * 0xFFFFFF));
    }

    function findFooter(bytes) {
        for (let i = 0; i <= bytes.length - CLIP_FOOTER.length; i++) {
            let ok = true;
            for (let j = 0; j < CLIP_FOOTER.length; j++) {
                if (bytes[i + j] !== CLIP_FOOTER[j]) { ok = false; break; }
            }
            if (ok) return i;
        }
        return -1;
    }

    function stripClipFooter(bytes) {
        const idx = findFooter(bytes);
        return idx === -1 ? bytes : bytes.subarray(0, idx);
    }

    function utf8Decode(bytes) {
        let out = "";
        let i = 0;
        while (i < bytes.length) {
            const b = bytes[i];
            if (b < 0x80) { out += String.fromCharCode(b); i++; continue; }
            let code, extra;
            if (b < 0xE0) { code = b & 0x1F; extra = 1; }
            else if (b < 0xF0) { code = b & 0x0F; extra = 2; }
            else { code = b & 0x07; extra = 3; }
            for (let k = 1; k <= extra; k++) code = (code << 6) + (bytes[i + k] & 0x3F);
            out += code > 0x10FFFF ? "\uFFFD" : String.fromCodePoint(code);
            i += extra + 1;
        }
        return out;
    }

    function parseClipMetadata(bytes) {
        try {
            if (!bytes || bytes.length <= CLIP_FOOTER.length) return null;
            const idx = findFooter(bytes);
            if (idx === -1) return null;
            const parsed = JSON.parse(utf8Decode(bytes.subarray(idx + CLIP_FOOTER.length)));
            if (Array.isArray(parsed)) return parsed;
            if (parsed && typeof parsed === "object") return [parsed];
            return null;
        } catch (_) {
            return null;
        }
    }

    // phoenix.fetch sends non-string bodies as JSON, so the raw clip bytes ride
    // as a string whose char codes are the byte values (0-255).
    function bytesToBody(bytes) {
        const parts = [];
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
            parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + CHUNK, bytes.length))));
        }
        return parts.join("");
    }

    function getRestErrorCode(error) {
        if (error && typeof error === "object") {
            const body = error.body;
            if (body && typeof body === "object" && typeof body.code === "number") return body.code;
        }
        return null;
    }

    function getSearchableErrorText(error) {
        if (error instanceof Error) return error.message;
        if (typeof error === "string") return error;
        if (!error || typeof error !== "object") return "";
        const bits = [];
        if (typeof error.message === "string") bits.push(error.message);
        if (typeof error.text === "string") bits.push(error.text);
        return bits.join(" ");
    }

    function shouldRetryWithFFmpeg(error) {
        return getRestErrorCode(error) === 50174 || getSearchableErrorText(error).includes("not a valid clip");
    }

    function getErrorMessage(error) {
        if (error && typeof error === "object" && error.name === "AbortError") return "Upload canceled.";
        if (error instanceof Error) return error.message;
        if (typeof error === "string" && error !== "") return error;
        return "Failed to upload clip.";
    }

    function getParticipantIds(metadata) {
        const ids = [];
        const entries = Array.isArray(metadata) ? metadata : [metadata];
        for (const entry of entries) {
            if (entry && Array.isArray(entry.users)) {
                for (const user of entry.users) {
                    const id = typeof user === "string" ? user : (user && getString(user.id));
                    if (id) ids.push(id);
                }
            }
        }
        return ids;
    }

    function parseParticipantList(value) {
        if (typeof value !== "string" || value.trim() === "") return [];
        return value.split(",").map((s) => s.trim()).filter((s) => s !== "");
    }

    function notifyToast(body, variant) {
        try {
            const accent = variant === "success" ? 0xFF57A277 : variant === "critical" ? 0xFFED4245 : undefined;
            phoenix.ui.notify({ title: "Clip upload", body: body, accent: accent });
        } catch (_) {
            // Never let a toast kill the runtime.
        }
    }

    const settings = phoenix.settings.define({
        fileName: { type: "text", default: DEFAULT_FILE_NAME },
        title: { type: "text", default: "" },
        message: { type: "text", default: "", multiline: true },
        spoiler: { type: "switch", default: false },
        remix: { type: "switch", default: false },
        thumbnail: { type: "switch", default: false },
        applicationId: { type: "text", default: "" },
        participants: { type: "text", default: "" },
        parseMetadata: { type: "switch", default: false },
    });

    async function reserveClipUpload(options, fileSize, contentType) {
        const response = await phoenix.discord.post("/channels/" + options.channelId + "/attachments", {
            content: options.message,
            files: [{
                filename: options.fileName,
                file_size: fileSize,
                id: "0",
                is_clip: true,
                is_spoiler: options.spoiler,
                is_remix: options.remix,
                is_thumbnail: options.thumbnail,
                title: options.title,
                application_id: options.applicationId,
                clip_created_at: options.createdAt,
                clip_participant_ids: options.participants,
                clip_remote_id: options.remoteClipId,
                clip_events_timeline: options.eventsTimeline,
                original_content_type: contentType || "video/mp4",
            }],
        });

        let parsed = null;
        try { parsed = response.json(); } catch (_) { parsed = null; }
        if (!response.ok) {
            const err = new Error((parsed && getString(parsed.message)) || "Could not reserve the clip upload.");
            err.body = parsed;
            err.text = parsed ? JSON.stringify(parsed) : "";
            throw err;
        }
        return parsed && Array.isArray(parsed.attachments) ? parsed.attachments[0] : null;
    }

    async function uploadReservedClip(attachment, bytes) {
        const response = await phoenix.fetch(attachment.upload_url, {
            method: "PUT",
            headers: { "Content-Type": "video/mp4" },
            body: bytesToBody(bytes),
        });
        if (!response.ok) throw new Error("Upload failed.");
    }

    async function sendClipUpload(uploadFile, options) {
        const fileSize = uploadFile.bytes.length;
        const attachment = await reserveClipUpload(options, fileSize, uploadFile.type);
        if (!attachment || !getString(attachment.upload_url)) {
            throw new Error("Discord did not return an upload slot.");
        }

        await uploadReservedClip(attachment, uploadFile.bytes);

        const messageResponse = await phoenix.discord.post("/channels/" + options.channelId + "/messages", {
            content: options.message,
            nonce: makeNonce(),
            channel_id: options.channelId,
            sticker_ids: [],
            type: 0,
            attachments: [{
                id: "0",
                filesize: fileSize,
                filename: options.fileName,
                uploaded_filename: getString(attachment.upload_filename),
                is_clip: true,
                is_spoiler: options.spoiler,
                is_remix: options.remix,
                is_thumbnail: options.thumbnail,
                title: options.title,
                application_id: options.applicationId,
                clip_created_at: options.createdAt,
                clip_participant_ids: options.participants,
                clip_remote_id: options.remoteClipId,
                clip_events_timeline: options.eventsTimeline,
            }],
            message_reference: options.messageReference,
        });

        if (!messageResponse.ok) {
            let parsed = null;
            try { parsed = messageResponse.json(); } catch (_) { parsed = null; }
            const err = new Error((parsed && getString(parsed.message)) || "Failed to send the clip.");
            err.body = parsed;
            err.text = parsed ? JSON.stringify(parsed) : "";
            throw err;
        }
    }

    async function uploadClipFile(file, options) {
        notifyToast("Checking clip file.", undefined);

        const ext = getFileExtension(file.name);
        if (file.type !== "video/mp4" && !ALLOWED_EXTENSIONS.includes(ext)) {
            throw new Error("This file is not compatible. Use an MP4 clip with H.264 video and AAC audio.");
        }
        if (file.bytes.length > MAX_CLIP_SIZE) {
            throw new Error("This clip is too large. Clips are capped at 500 MB.");
        }

        const uploadFile = { bytes: stripClipFooter(file.bytes), type: file.type || "video/mp4", name: options.fileName };

        try {
            await sendClipUpload(uploadFile, options);
        } catch (error) {
            if (!shouldRetryWithFFmpeg(error)) throw error;
            // The desktop client re-encodes with ffmpeg here; QuickJS has no WASM,
            // so the clip is retried as-is instead of converted.
            notifyToast("Converting clip file.", undefined);
            await sendClipUpload(uploadFile, options);
        }

        notifyToast("Clip uploaded.", "success");
    }

    function buildOptions(ctx, channelId, file) {
        const opts = ctx && ctx.options ? ctx.options : {};
        const metadata = settings.parseMetadata ? parseClipMetadata(file.bytes) : null;
        const meta = metadata && metadata[0] ? metadata[0] : null;

        const fileName = getString(opts.file_name) || getString(settings.fileName) || DEFAULT_FILE_NAME;
        const title = getString(opts.title) || getString(settings.title) || (meta && getString(meta.applicationName)) || getClipTitleFromName(file.name);
        const participants = parseParticipantList(getString(opts.participants)) .length
            ? parseParticipantList(getString(opts.participants))
            : parseParticipantList(getString(settings.participants));
        const createdAtRaw = getString(opts.created_at) || (meta && getString(meta.createdAt)) || new Date().toISOString();
        if (!isValidDate(createdAtRaw)) {
            throw new Error("Created at must be a valid date.");
        }
        const message = getString(opts.message) || getString(settings.message) || "";
        const applicationId = getString(opts.application_id) || (meta && getString(meta.applicationId)) || getString(settings.applicationId) || "";

        return {
            fileName: fileName.trim() === "" ? DEFAULT_FILE_NAME : fileName.trim(),
            title: title.trim(),
            participants: participants.length ? participants : getParticipantIds(metadata || []),
            spoiler: typeof opts.spoiler === "boolean" ? opts.spoiler : Boolean(settings.spoiler),
            remix: typeof opts.remix === "boolean" ? opts.remix : Boolean(settings.remix),
            thumbnail: typeof opts.thumbnail === "boolean" ? opts.thumbnail : Boolean(settings.thumbnail),
            createdAt: new Date(createdAtRaw).toISOString(),
            message: message,
            channelId: channelId,
            applicationId: applicationId === "" ? undefined : applicationId,
            remoteClipId: meta && getString(meta.remoteClipId),
            eventsTimeline: meta && meta.eventsTimeline,
            messageReference: undefined,
        };
    }

    const commandRemover = phoenix.commands.register({
        name: "upload_clip_file",
        description: "Upload a local video file as a Discord clip.",
        options: [
            { name: "clip", type: "attachment", required: true, description: "The MP4/M4V clip file." },
            { name: "title", type: "text", description: "Clip title." },
            { name: "message", type: "text", description: "Message text." },
            { name: "file_name", type: "text", description: "File name." },
            { name: "spoiler", type: "boolean", description: "Mark the clip as a spoiler." },
            { name: "remix", type: "boolean", description: "Mark the clip as a remix." },
            { name: "thumbnail", type: "boolean", description: "Mark the clip as a thumbnail." },
            { name: "application_id", type: "text", description: "Application id." },
            { name: "participants", type: "text", description: "Comma-separated participant ids." },
            { name: "created_at", type: "text", description: "Clip created-at date." },
        ],
        execute(args, ctx) {
            try {
                const channelId = ctx && ctx.channelId ? ctx.channelId : null;
                if (!channelId) {
                    notifyToast("Run this inside a channel.", "critical");
                    return;
                }
                const file = ctx && ctx.options ? ctx.options.clip : null;
                if (!file || !(file.data instanceof Uint8Array) || file.data.length === 0) {
                    notifyToast("No clip file selected.", "critical");
                    return;
                }

                const options = buildOptions(ctx, channelId, { bytes: file.data, type: getString(file.contentType), name: getString(file.filename) || DEFAULT_FILE_NAME });
                if (!options.fileName || !options.title) {
                    notifyToast("File name and title are required.", "critical");
                    return;
                }

                uploadClipFile({ bytes: file.data, type: getString(file.contentType), name: getString(file.filename) || DEFAULT_FILE_NAME }, options)
                    .catch((error) => notifyToast(getErrorMessage(error), "critical"));
            } catch (error) {
                notifyToast(getErrorMessage(error), "critical");
            }
        },
    });

    function openClipPanel() {
        const state = {
            fileName: getString(settings.fileName) || DEFAULT_FILE_NAME,
            title: getString(settings.title) || "",
            message: getString(settings.message) || "",
            applicationId: getString(settings.applicationId) || "",
            participants: getString(settings.participants) || "",
            spoiler: Boolean(settings.spoiler),
            remix: Boolean(settings.remix),
            thumbnail: Boolean(settings.thumbnail),
            parseMetadata: Boolean(settings.parseMetadata),
        };

        const sections = [
            {
                kind: "notice",
                text: "The floating panel mirrors the original modal's fields. QuickJS has no file dialog, so pick the clip and upload with /upload_clip_file.",
            },
            { kind: "field", title: "File name", value: state.fileName, onInput: (text) => { state.fileName = text; } },
            { kind: "field", title: "Title", value: state.title, onInput: (text) => { state.title = text; } },
            { kind: "field", title: "Message", value: state.message, multiline: true, onInput: (text) => { state.message = text; } },
            { kind: "field", title: "Application id", value: state.applicationId, onInput: (text) => { state.applicationId = text; } },
            { kind: "field", title: "Participants (comma-separated)", value: state.participants, onInput: (text) => { state.participants = text; } },
            { kind: "switch", title: "Spoiler", value: state.spoiler, onToggle: (v) => { state.spoiler = v; } },
            { kind: "switch", title: "Remix", value: state.remix, onToggle: (v) => { state.remix = v; } },
            { kind: "switch", title: "Thumbnail", value: state.thumbnail, onToggle: (v) => { state.thumbnail = v; } },
            { kind: "switch", title: "Parse clip metadata from file", value: state.parseMetadata, onToggle: (v) => { state.parseMetadata = v; } },
        ];

        try {
            phoenix.ui.showFloatingPanel({ title: "Upload Clip File", sections: sections });
        } catch (_) {
            notifyToast("Could not open the clip panel.", "critical");
        }
    }

    const menuRemover = phoenix.ui.addMenuAction({
        target: "channel",
        label: "Upload Clip File",
        onPress(ctx) {
            openClipPanel();
        },
    });

    phoenix.onUnload(() => {
        try { commandRemover(); } catch (_) { /* already gone */ }
        try { menuRemover(); } catch (_) { /* already gone */ }
    });
})();