// @description Manage your server emojis and stickers: clone any emoji or sticker from a message into another server, rename, delete, copy link, open link, and check slot counts before uploading.
// @version 1.1.5
// @author Mr2Fast
// @permissions discord http
/**
 * ExpressionManager port for Sunbird/Phoenix - ported by Mr2Fast and Qwen4.
 * Original: expressionManager by Ven, Nuckyz, scattagain and sadan, plus
 * ExpressionCloner by Narukami. Folded into one plugin: every clone/copy/edit/
 * delete surface lives here, and the duplicate slot counters and name
 * sanitizer from ExpressionCloner are baked in.
 *
 * Notes on what the port does differently:
 * - The Vencord clone fetches the original image as a blob and re-uploads it
 *   as a File. Phoenix JS fetch only exposes text bodies, so the clone is
 *   best-effort: it hands the CDN string body to the multipart form with the
 *   emoji/sticker MIME type. A sticker fetched as an APNG can come back as its
 *   static PNG frame; LOTTIE stickers (format_type 3) are skipped, like the
 *   originals.
 * - No DOM/React. Menus come from phoenix.ui.addMessageAction (message long
 *   press), phoenix.ui.choose (bottom sheet server picker), phoenix.ui.toast
 *   and phoenix.ui.notify.
 *
 * 1.1.0: clone reads permission bits (ADMINISTRATOR, MANAGE_GUILD_EXPRESSIONS,
 *   CREATE_GUILD_EXPRESSIONS) instead of permission names, and falls back to the
 *   member's own permissions when the guild list omits them, so the server picker
 *   actually appears. Rename opens a page with a text field so you pick the new
 *   name instead of re-saving the old one.
 *
 * 1.1.1: notify sends the message as body (Phoenix reads body, not text) with a red
 *   accent for errors, and clone/rename check the response status so a failed upload
 *   reports instead of falsely toasting success.
 *
 * 1.1.2: the CDN image pull drops the forced browser User-Agent and Accept headers and
 *   lets Phoenix's fetch use its own defaults, fixing the 415 the CDN answered.
 *
 * 1.1.3: the emoji clone no longer forces the .gif path. Discord answers 415 on the
 *   .gif URL for static emoji and serves GIF only for animated ones, so the clone now
 *   probes GIF first and falls back to WebP for static emoji, then uploads with the
 *   matching extension and MIME type. Copy Emoji Link picks the format the same way.
 *
 * 1.1.4: sticker clone measures the fetched image and bails with a clear message when
 *   it exceeds MAX_STICKER_SIZE_BYTES. Phoenix JS has no byte path, so the image
 *   round-trips through lossy text() and inflates on the way back out; Discord caps the
 *   uploaded asset at 32 MiB, so an oversized sticker would otherwise fail with a raw
 *   400 instead of a readable warning.
 *
 * 1.1.5: the emoji clone pulls WebP straight from the CDN instead of probing the .gif
 *   path first, which is what made the CDN answer 415 for WebP-backed emoji (Discord
 *   serves every emoji as WebP regardless of its original format). The sticker clone
 *   pulls at 512px instead of 4096px so the upscaled asset stays under Discord's 32 MiB
 *   cap instead of tripping error 50045.
 */
(function () {
	"use strict";

	const CDN = "https://cdn.discordapp.com";
	const EMOJI_URL_RE = /^https:\/\/cdn\.discordapp\.com\/emojis\/(\d+)\.\w+/;
	// Discord default emoji/sticker slots by boost tier, plus MORE_STICKERS + tier 3 = 120.
	const PREMIUM_TIER_STICKER_LIMIT = { 0: 5, 1: 15, 2: 30, 3: 60 };
	const MORE_STICKERS_TIER3 = 120;
	const MAX_STICKER_SIZE_BYTES = 512 * 1024;
	const STICKER_EXT = { 1: "png", 2: "png", 3: "json", 4: "gif" }; // PNG, APNG, LOTTIE, GIF

	function toast(text) {
		phoenix.ui.toast(text);
	}

	function notify(text, danger) {
		// Phoenix's notify reads body for the message and accent (32-bit ARGB) for the
		// badge color; there is no text or variant option.
		phoenix.ui.notify({ title: "Expression Manager", body: text, accent: danger ? 0xFFFF0000 : undefined });
	}

	function sleep(ms) {
		return phoenix.sleep(ms);
	}

	function sanitizeEmojiName(name) {
		const trimmed = (name || "").trim();
		return trimmed.replace(/\s+/g, "_").replace(/[^A-Za-z0-9_\-]/g, "");
	}

	function emojiUrl(emojiId, size, animated) {
		// Only used by "Copy Emoji Link" now (the clone fetches WebP directly in
		// fetchEmojiAsset). Animated emojis get a .gif URL, static ones get .webp.
		// This just hands the user a URL to paste, it is not a plugin fetch, so no
		// 415 risk here.
		const ext = animated ? "gif" : "webp";
		return `${CDN}/emojis/${emojiId}.${ext}?size=${size}`;
	}

	function stickerUrl(stickerId, ext, size) {
		return `${CDN}/stickers/${stickerId}.${STICKER_EXT[ext] || "png"}?size=${size}&lossless=true&animated=true`;
	}

	async function okOrThrow(res) {
		if (!res.ok) {
			let detail = "";
			try { detail = await res.text(); } catch (_) { /* ignore */ }
			throw new Error(`Discord API ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
		}
	}

	async function jsonOrThrow(res) {
		await okOrThrow(res);
		return res.json();
	}

	async function getJson(path) {
		return jsonOrThrow(await phoenix.discord.get(path));
	}

	async function del(path) {
		const res = await phoenix.discord.delete(path);
		if (!res.ok && res.status !== 204) {
			let detail = "";
			try { detail = await res.text(); } catch (_) { /* ignore */ }
			throw new Error(`Discord API ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
		}
	}

	async function getMe() {
		return getJson("/users/@me");
	}

	async function getGuild(guildId) {
		return getJson(`/guilds/${guildId}`);
	}

	async function getGuildEmojis(guildId) {
		return getJson(`/guilds/${guildId}/emojis`);
	}

	async function getGuildStickers(guildId) {
		return getJson(`/guilds/${guildId}/stickers`);
	}

	function maxEmojiSlots(guild) {
		const tier = typeof guild.premium_type === "number" ? guild.premium_type : (guild.premiumTier || 0);
		const extra = guild.premiumFeatures && typeof guild.premiumFeatures.additionalEmojiSlots === "number"
			? guild.premiumFeatures.additionalEmojiSlots : 0;
		const base = tier === 3 ? 250 : tier === 2 ? 200 : tier === 1 ? 150 : 100;
		return base + extra;
	}

	function maxStickerSlots(guild) {
		const tier = typeof guild.premium_type === "number" ? guild.premium_type : (guild.premiumTier || 0);
		const features = guild.features || [];
		if (features.includes("MORE_STICKERS") && tier === 3) return MORE_STICKERS_TIER3;
		return PREMIUM_TIER_STICKER_LIMIT[tier] || PREMIUM_TIER_STICKER_LIMIT[0];
	}

	// Discord serializes permissions as a variable-length integer string (API v8+), so this
	// reads the bits, not permission names. ADMINISTRATOR, MANAGE_GUILD_EXPRESSIONS (the old
	// MANAGE_EMOJIS_AND_STICKERS shares the same bit) and CREATE_GUILD_EXPRESSIONS all let a
	// member add or manage emojis and stickers.
	const EXPRESSION_PERMISSION_BITS = [
		BigInt(1) << BigInt(3),  // ADMINISTRATOR
		BigInt(1) << BigInt(30), // MANAGE_GUILD_EXPRESSIONS
		BigInt(1) << BigInt(43)  // CREATE_GUILD_EXPRESSIONS
	];

	function permissionsAllowExpressions(perms) {
		if (perms === undefined || perms === null) return false;
		if (Array.isArray(perms)) {
			return perms.some(p =>
				p === "ADMINISTRATOR" || p === "MANAGE_GUILD_EXPRESSIONS" ||
				p === "MANAGE_EMOJIS_AND_STICKERS" || p === "CREATE_GUILD_EXPRESSIONS"
			);
		}
		let value;
		try { value = BigInt(perms); } catch (_) { return false; }
		return EXPRESSION_PERMISSION_BITS.some(bit => (value & bit) !== 0n);
	}

	async function guildCanManageExpressions(guild, meId) {
		if (guild.owner_id === meId) return true;
		let perms = guild.permissions;
		if (perms === undefined || perms === null) {
			// The partial guild from /users/@me/guilds usually carries no permissions field,
			// so read the member's own permissions instead.
			try {
				const member = await getJson(`/guilds/${guild.id}/members/@me`);
				perms = member.permissions;
			} catch (_) {
				return false;
			}
		}
		return permissionsAllowExpressions(perms);
	}

	async function candidateGuilds(meId, kind) {
		const guilds = await getJson("/users/@me/guilds");
		const out = [];
		for (const guild of guilds) {
			if (!(await guildCanManageExpressions(guild, meId))) continue;
			try {
				const full = await getGuild(guild.id);
				const list = kind === "emoji" ? await getGuildEmojis(guild.id) : await getGuildStickers(guild.id);
				const count = Array.isArray(list) ? list.length : 0;
				const max = kind === "emoji" ? maxEmojiSlots(full) : maxStickerSlots(full);
				if (count < max) out.push({ id: guild.id, name: guild.name, count, max });
			} catch (_) {
				// Guild we cannot read: skip it.
			}
		}
		out.sort((a, b) => a.name.localeCompare(b.name));
		return out;
	}

	async function pickGuild(kind) {
		const me = await getMe();
		const candidates = await candidateGuilds(me.id, kind);
		if (!candidates.length) {
			notify(`No server has open ${kind === "emoji" ? "emoji" : "sticker"} slots and you have permissions there.`, true);
			return null;
		}
		const options = candidates.map(g => ({ label: `${g.name} (${g.count}/${g.max})` }));
		const picked = await phoenix.ui.choose({
			title: `Pick a server for the ${kind}`,
			message: "Slots show as count/max.",
			options
		});
		if (picked < 0) return null;
		return candidates[picked];
	}

	async function fetchCdnText(url) {
		const res = await phoenix.fetch(url, { redirectHosts: ["cdn.discordapp.com"] });
		if (!res.ok) throw new Error(`CDN fetch failed: ${res.status}`);
		const text = await res.text();
		if (!text) throw new Error("CDN returned an empty body");
		return text;
	}

	// Discord serves every emoji as WebP regardless of its original format, so pull WebP
	// directly instead of probing the .gif path first. The old GIF-first probe is what
	// made the CDN answer 415 for WebP-backed emojis; WebP keeps animated emoji animated.
	async function fetchEmojiAsset(emojiId) {
		const opts = { redirectHosts: ["cdn.discordapp.com"] };
		const res = await phoenix.fetch(`${CDN}/emojis/${emojiId}.webp?size=128`, opts);
		if (!res.ok) throw new Error(`CDN fetch failed: ${res.status}`);
		const text = await res.text();
		if (!text) throw new Error("CDN returned an empty body");
		return { text, ext: "webp", contentType: "image/webp" };
	}

	function multipartBody(fields, file) {
		const boundary = `----PhoenixExpressionManager${Date.now().toString(36)}`;
		let body = "";
		for (const field of fields) {
			body += `--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"\r\n\r\n${field.value}\r\n`;
		}
		body += `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n${file.content}\r\n`;
		body += `--${boundary}--\r\n`;
		return { body, contentType: `multipart/form-data; boundary=${boundary}` };
	}

	async function cloneEmoji(sourceEmojiId, sourceName) {
		const guild = await pickGuild("emoji");
		if (!guild) return;
		const name = sanitizeEmojiName(sourceName) || "FakeNitroEmoji";
		if (name.length < 2 || name.length > 32) {
			notify("Emoji name must be 2 to 32 characters.", true);
			return;
		}
		let existing = [];
		try { existing = await getGuildEmojis(guild.id); } catch (_) { /* ignore */ }
		if (existing.some(e => e.name === name)) {
			notify(`A server already has an emoji named ${name}.`, true);
			return;
		}
		let asset;
		try {
			asset = await fetchEmojiAsset(sourceEmojiId);
		} catch (err) {
			notify(`Could not fetch the emoji: ${err.message}`, true);
			return;
		}
		const mp = multipartBody(
			[{ name: "name", value: name }],
			{ name: "file", filename: `${name}.${asset.ext}`, contentType: asset.contentType, content: asset.text }
		);
		try {
			await okOrThrow(await phoenix.discord.post(`/guilds/${guild.id}/emojis`, mp.body, { headers: { "Content-Type": mp.contentType } }));
			toast(`Cloned ${name} into ${guild.name}`);
		} catch (err) {
			notify(`Clone failed: ${err.message}`, true);
		}
	}

	async function cloneSticker(sticker) {
		if (sticker.format_type === 3) {
			notify("LOTTIE stickers cannot be cloned (no byte path in Phoenix JS).", true);
			return;
		}
		const guild = await pickGuild("sticker");
		if (!guild) return;
		let name = sanitizeEmojiName(sticker.name) || "Sticker";
		if (name.length < 2 || name.length > 30) {
			notify("Sticker name must be 2 to 30 characters.", true);
			return;
		}
		let existing = [];
		try { existing = await getGuildStickers(guild.id); } catch (_) { /* ignore */ }
		if (existing.some(s => s.name === name)) {
			notify(`A server already has a sticker named ${name}.`, true);
			return;
		}
		let image;
		try {
			// Pull at 512px, not 4096px. The big 4096 upscale is what pushed the asset
			// past Discord's 32 MiB cap (error 50045); 512px keeps the upload small.
			image = await fetchCdnText(stickerUrl(sticker.id, sticker.format_type, 512));
		} catch (err) {
			notify(`Could not fetch the sticker: ${err.message}`, true);
			return;
		}
		// Phoenix JS has no byte path, so the image round-trips through lossy text() and
		// inflates on the way back out. Discord caps the uploaded asset at 32 MiB,
		// so bail early with a clear message instead of letting a fat sticker hit a raw 400.
		if (image.length > MAX_STICKER_SIZE_BYTES) {
			notify(`That sticker is too large to clone (${Math.round(image.length / 1024)} KB).`, true);
			return;
		}
		const ext = STICKER_EXT[sticker.format_type] || "png";
		const contentType = ext === "gif" ? "image/gif" : ext === "json" ? "application/json" : "image/png";
		const mp = multipartBody(
			[
				{ name: "name", value: name },
				{ name: "description", value: sticker.description || "" },
				{ name: "tags", value: sticker.tags || "\u{1F47B}" }
			],
			{ name: "file", filename: `${name}.${ext}`, contentType, content: image }
		);
		try {
			await okOrThrow(await phoenix.discord.post(`/guilds/${guild.id}/stickers`, mp.body, { headers: { "Content-Type": mp.contentType } }));
			toast(`Cloned ${name} into ${guild.name}`);
		} catch (err) {
			notify(`Clone failed: ${err.message}`, true);
		}
	}

	function channelIdOf(ctx) {
		if (ctx && ctx.message && ctx.message.channel_id) return ctx.message.channel_id;
		return (ctx && ctx.channelId) || null;
	}

	async function homeGuildId(ctx) {
		const channelId = channelIdOf(ctx);
		if (!channelId) return null;
		try {
			const channel = await getJson(`/channels/${channelId}`);
			return channel.guild_id || null;
		} catch (_) {
			return null;
		}
	}

	async function renameEmoji(ctx, emojiId, currentName) {
		const guildId = await homeGuildId(ctx);
		if (!guildId) {
			notify("Could not find the server for this emoji.", true);
			return;
		}
		if (!phoenix.ui.openPage) {
			notify("Renaming needs a Phoenix build with page support.", true);
			return;
		}
		let typed = currentName || "";
		let handle = null;
		const submit = async () => {
			const name = sanitizeEmojiName(typed);
			if (name.length < 2 || name.length > 32) {
				notify("Emoji name must be 2 to 32 characters (letters, numbers, _ or -).", true);
				return;
			}
			try {
				await okOrThrow(await phoenix.discord.patch(`/guilds/${guildId}/emojis/${emojiId}`, { name }));
				toast(`Renamed to ${name}`);
				if (handle) handle.close();
			} catch (err) {
				notify(`Rename failed: ${err.message}`, true);
			}
		};
		handle = phoenix.ui.openPage({
			title: "Rename emoji",
			sections: [
				{
					type: "field",
					title: "Emoji name",
					description: "2 to 32 characters. Letters, numbers, underscore and dash.",
					value: currentName || "",
					onInput(text) { typed = text; }
				},
				{
					type: "buttons",
					buttons: [
						{ label: "Rename", primary: true, onPress() { void submit(); } }
					]
				}
			]
		});
	}

	async function deleteEmoji(ctx, emojiId) {
		const guildId = await homeGuildId(ctx);
		if (!guildId) {
			notify("Could not find the server for this emoji.", true);
			return;
		}
		try {
			await del(`/guilds/${guildId}/emojis/${emojiId}`);
			toast("Deleted");
		} catch (err) {
			notify(`Delete failed: ${err.message}`, true);
		}
	}

	async function deleteSticker(ctx, stickerId) {
		const guildId = await homeGuildId(ctx);
		if (!guildId) {
			notify("Could not find the server for this sticker.", true);
			return;
		}
		try {
			await del(`/guilds/${guildId}/stickers/${stickerId}`);
			toast("Deleted");
		} catch (err) {
			notify(`Delete failed: ${err.message}`, true);
		}
	}

	function copyLink(url) {
		phoenix.ui.copy(url);
		toast("Link copied!");
	}

	function openLink(url) {
		if (!phoenix.ui.openUrl) {
			toast("Open link is not available here.");
			return;
		}
		try {
			phoenix.ui.openUrl(url);
		} catch (_) {
			toast("Could not open that link.");
		}
	}

	// --- message context ---

	function findEmojiInMessage(message) {
		if (!message) return null;
		const reactions = message.reactions || [];
		for (const reaction of reactions) {
			const emoji = reaction.emoji;
			if (emoji && emoji.id) return { id: emoji.id, name: emoji.name || null, animated: !!emoji.animated };
		}
		const content = message.content || "";
		// Capture the leading "a" so we know whether the emoji is animated (<a:name:id>).
		const match = content.match(/<(a?):(\w+)(?:~\d+)?: ?(\d+)>/);
		if (match) return { id: match[3], name: match[2], animated: match[1] === "a" };
		const urlMatch = content.match(EMOJI_URL_RE);
		if (urlMatch) return { id: urlMatch[1], name: null, animated: false };
		return null;
	}

	function findStickerInMessage(message) {
		if (!message) return null;
		const items = message.sticker_items || [];
		if (items.length) return items[0];
		const stickers = message.stickers || [];
		if (stickers.length) return stickers[0];
		return null;
	}

	function visibleForEmoji(ctx) {
		const emoji = findEmojiInMessage(ctx.message);
		return !!emoji && !!ctx.message;
	}

	function visibleForSticker(ctx) {
		const sticker = findStickerInMessage(ctx.message);
		return !!sticker && !!ctx.message;
	}

	phoenix.ui.addMessageAction({
		label: "Clone Emoji",
		icon: "res://ic_mana_cloud_upload",
		visible: visibleForEmoji,
		onPress: async (ctx) => {
			const emoji = findEmojiInMessage(ctx.message);
			if (!emoji) return;
			await cloneEmoji(emoji.id, emoji.name);
		}
	});

	phoenix.ui.addMessageAction({
		label: "Clone Sticker",
		icon: "res://ic_mana_cloud_upload",
		visible: visibleForSticker,
		onPress: async (ctx) => {
			const sticker = findStickerInMessage(ctx.message);
			if (!sticker) return;
			await cloneSticker(sticker);
		}
	});

	phoenix.ui.addMessageAction({
		label: "Copy Emoji Link",
		icon: "res://ic_mana_linkshell",
		visible: visibleForEmoji,
		onPress: (ctx) => {
			const emoji = findEmojiInMessage(ctx.message);
			if (emoji) copyLink(emojiUrl(emoji.id, 512, emoji.animated));
		}
	});

	phoenix.ui.addMessageAction({
		label: "Copy Sticker Link",
		icon: "res://ic_mana_linkshell",
		visible: visibleForSticker,
		onPress: (ctx) => {
			const sticker = findStickerInMessage(ctx.message);
			if (sticker) copyLink(stickerUrl(sticker.id, sticker.format_type, 512));
		}
	});

	phoenix.ui.addMessageAction({
		label: "Open Sticker",
		icon: "res://ic_mana_browser_link",
		visible: visibleForSticker,
		onPress: (ctx) => {
			const sticker = findStickerInMessage(ctx.message);
			if (sticker) openLink(stickerUrl(sticker.id, sticker.format_type, 512));
		}
	});

	phoenix.ui.addMessageAction({
		label: "Rename Emoji",
		icon: "res://ic_mana_paintbrush_thick",
		visible: visibleForEmoji,
		onPress: async (ctx) => {
			const emoji = findEmojiInMessage(ctx.message);
			if (!emoji) return;
			await renameEmoji(ctx, emoji.id, emoji.name);
		}
	});

	phoenix.ui.addMessageAction({
		label: "Delete Emoji",
		icon: "res://ic_mana_trash",
		danger: true,
		visible: visibleForEmoji,
		onPress: async (ctx) => {
			const emoji = findEmojiInMessage(ctx.message);
			if (!emoji) return;
			await deleteEmoji(ctx, emoji.id);
		}
	});

	phoenix.ui.addMessageAction({
		label: "Delete Sticker",
		icon: "res://ic_mana_trash",
		danger: true,
		visible: visibleForSticker,
		onPress: async (ctx) => {
			const sticker = findStickerInMessage(ctx.message);
			if (!sticker) return;
			await deleteSticker(ctx, sticker.id);
		}
	});

	toast("Expression Manager loaded");
})();