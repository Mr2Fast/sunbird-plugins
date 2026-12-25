// @description Long-press a message to spam a fixed set of pride reactions, or type custom text whose letters become regional-indicator reactions (duplicate letters are dropped except a, b and o, which may appear twice).
// @version 1.0.0
// @author Mr2Fast
// @permissions discord
/*
 * Emoji Spam — authored for Sunbird/Phoenix.
 *
 * What it does: adds two message long-press actions.
 *   "Emoji Spam"        reacts with the fixed set:
 *                       🇮🇱 🇮🇳 ✡️ 🇬 🇦 🇾 🌈 🏳️‍🌈 🏳️‍⚧️
 *                       (:flag_il: :flag_in: :star_of_david:
 *                        :regional_indicator_g: :regional_indicator_a:
 *                        :regional_indicator_y: :rainbow: :rainbow_flag:
 *                        :transgender_flag:)
 *   "Emoji Spam: Text"  opens a page with a text box. Whatever you type is
 *                       turned into reactions: every letter becomes its
 *                       regional-indicator emoji (a = 🇦 ... z = 🇿). A letter
 *                       is only reacted once per word, except a, b and o,
 *                       which are allowed up to 2 occurrences. Anything that
 *                       is not a letter (spaces, digits, punctuation) is
 *                       skipped.
 *
 * How it works: there is no DOM here, so both entry points come from
 * phoenix.ui.addMessageAction (message long-press menu). The custom-text
 * box is phoenix.ui.openPage with a field section plus a submit button,
 * the same shape expressionManager uses for renames. Reactions go out over
 * REST: PUT /channels/{cid}/messages/{mid}/reactions/{emoji} with the raw
 * Unicode emoji in the path, 250ms apart like the other ports' pacing, so
 * the burst does not trip Discord's rate limits.
 */
(() => {
	// Fixed reaction set, as raw Unicode (Discord REST wants the character,
	// not the shortcode name).
	const FIXED = [
		"\u{1F1EE}\u{1F1F1}", // :flag_il:
		"\u{1F1EE}\u{1F1F3}", // :flag_in:
		"\u{2721}\u{FE0F}",   // :star_of_david:
		"\u{1F1EC}",          // :regional_indicator_g:
		"\u{1F1E6}",          // :regional_indicator_a:
		"\u{1F1FE}",          // :regional_indicator_y:
		"\u{1F308}",          // :rainbow:
		"\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}\u{FE0F}", // :rainbow_flag:
		"\u{1F3F3}\u{FE0F}\u{200D}\u{26A7}\u{FE0F}"   // :transgender_flag:
	];

	// Letters that may show up twice in the custom text.
	const DOUBLE_OK = "abo";
	const MAX_OCCURRENCES = 2;

	function toast(text) {
		if (phoenix.ui && phoenix.ui.toast) phoenix.ui.toast(text);
	}

	function notify(text, danger) {
		if (phoenix.ui && phoenix.ui.notify) {
			phoenix.ui.notify({ title: "Emoji Spam", body: text, accent: danger ? 0xFFFF0000 : undefined });
		} else {
			toast(text);
		}
	}

	// Regional indicator: a = U+1F1E6, so letter c is U+1F1E6 + (c - a).
	function letterToEmoji(char) {
		const code = char.toLowerCase().charCodeAt(0);
		if (code < 97 || code > 122) return null;
		return String.fromCodePoint(0x1F1E6 + (code - 97));
	}

	// Turns typed text into a reaction list. Letters only; a letter appears
	// once unless it is a, b or o, which are capped at MAX_OCCURRENCES.
	function textToReactions(text) {
		const counts = {};
		const out = [];
		for (const char of text) {
			const emoji = letterToEmoji(char);
			if (!emoji) continue; // skip spaces, digits, punctuation
			const key = char.toLowerCase();
			const cap = DOUBLE_OK.indexOf(key) !== -1 ? MAX_OCCURRENCES : 1;
			counts[key] = counts[key] || 0;
			if (counts[key] >= cap) continue; // duplicate letter dropped
			counts[key]++;
			out.push(emoji);
		}
		return out;
	}

	async function addReaction(channelId, messageId, emoji) {
		const path = "/channels/" + channelId + "/messages/" + messageId +
			"/reactions/" + encodeURIComponent(emoji);
		try {
			const res = await phoenix.discord.put(path);
			return !!res && (res.ok || res.status === 204);
		} catch (_) {
			return false;
		}
	}

	// Adds reactions one at a time, paced 250ms apart like the other ports.
	async function spamReactions(channelId, messageId, emojis) {
		let added = 0;
		for (const emoji of emojis) {
			const ok = await addReaction(channelId, messageId, emoji);
			if (ok) added++;
			await phoenix.sleep(250);
		}
		if (added === 0) {
			notify("Could not add any reactions to that message.", true);
		} else if (added < emojis.length) {
			notify(`Added ${added} of ${emojis.length} reactions.`, true);
		}
	}

	function messageTargets(ctx) {
		// addMessageAction contexts carry the message id and channel id, and
		// sometimes the cached message; cover both shapes.
		const message = ctx && ctx.message;
		const messageId = (ctx && ctx.messageId) || (message && message.id) || null;
		const channelId = (ctx && ctx.channelId) || (message && message.channel_id) || null;
		if (!messageId || !channelId) return null;
		return { channelId, messageId };
	}

	phoenix.ui.addMessageAction({
		label: "Emoji Spam",
		icon: "res://ic_mana_reactions",
		onPress: async (ctx) => {
			const targets = messageTargets(ctx);
			if (!targets) return;
			await spamReactions(targets.channelId, targets.messageId, FIXED);
		}
	});

	phoenix.ui.addMessageAction({
		label: "Emoji Spam: Text",
		icon: "res://ic_mana_reactions",
		onPress: async (ctx) => {
			const targets = messageTargets(ctx);
			if (!targets) return;
			if (!phoenix.ui.openPage) {
				notify("Custom text needs a Phoenix build with page support.", true);
				return;
			}
			const typed = { value: "" };
			const submit = async () => {
				const emojis = textToReactions(typed.value);
				if (!emojis.length) {
					notify("Type at least one letter (a-z).", true);
					return;
				}
				await spamReactions(targets.channelId, targets.messageId, emojis);
			};
			phoenix.ui.openPage({
				title: "Emoji Spam: custom text",
				sections: [
					{
						type: "field",
						title: "Text to spell",
						description: "Letters become regional-indicator reactions. Duplicates are dropped except a, b and o (max 2).",
						value: "",
						onInput(text) { typed.value = text; }
					},
					{
						type: "buttons",
						buttons: [
							{ label: "React", primary: true, onPress() { void submit(); } }
						]
					}
				]
			});
		}
	});

	toast("Emoji Spam loaded");
})();