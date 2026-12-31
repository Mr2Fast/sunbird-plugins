// @description Show locked No Access rows in the native channel list
// @version 1.0.0
// @author Shanlayz
// @platform windows-x86_64
// @permissions gateway rewrite gateway-send discord messages

const MASKED = 131072;
const VIEW = 1024n;
// Reactions, send, history, voice connect/speak, threads and voice messages.
const READ_ONLY = String([6, 11, 16, 20, 21, 35, 36, 38, 46].reduce((mask, bit) =>
   mask | (1n << BigInt(bit)), 0n));
const labels = { 0: "Text", 2: "Voice", 4: "Category", 5: "Announcements",
   13: "Stage", 15: "Forum", 16: "Media" };
const voiceTypes = new Set([2, 13]);
const originals = new Map();
const cards = new Map();
const callers = new Map();
const changed = new Set();
let account = phoenix.here?.()?.userId;
let epoch = 0;
let scanning = false;
let stopped = false;
let suspended = false;

const settings = phoenix.settings.define({
   text: { type: "switch", title: "Text and announcements", default: true, onChange: redraw },
   voice: { type: "switch", title: "Voice and stages", default: true, onChange: redraw },
   forums: { type: "switch", title: "Forums and media", default: true, onChange: redraw },
   categories: { type: "switch", title: "Hidden categories", default: true, onChange: redraw },
   refresh: { type: "button", title: "Rescan current server", onPress() { void scan(true); } },
});

function enabled(type) {
   if (type === 4) return settings.categories;
   if (voiceTypes.has(type)) return settings.voice;
   if (type === 15 || type === 16) return settings.forums;
   return settings.text;
}

// Only project an explicit Discord placeholder. Never infer one from a name,
// missing member data, roles, or a failed HTTP request.
function masked(ch) {
   return ch && /^\d+$/.test(ch.id) && labels[ch.type] && (Number(ch.flags) & MASKED) !== 0;
}

function display(ch) {
   if (!enabled(ch.type)) return ch;
   // Phoenix draws the lock from the everyone deny. Keep the local viewer
   // read-only even if this account has other permissions in the guild.
   return { ...ch, name: "No Access", flags: ch.flags & ~MASKED, last_message_id: null,
      permission_overwrites: [
         { type: 0, id: ch.guild_id, allow: "0", deny: String(VIEW) },
         { type: 1, id: account, allow: String(VIEW), deny: READ_ONLY },
      ] };
}

function clearCard(id) {
   const message = cards.get(id);
   cards.delete(id);
   if (message) {
      try { phoenix.messages.deleteLocal(id, message); } catch { /* already gone */ }
   }
}

function forget(id) {
   originals.delete(id);
   clearCard(id);
   callers.delete(id);
   if (scanning) changed.add(id);
}

function receive(ch, guild = ch?.guild_id) {
   if (suspended || !account || !guild || !ch?.id) return;
   if (scanning) changed.add(ch.id);
   if (!masked(ch)) {
      if (ch.flags != null || (ch.name && ch.name !== "___hidden___")) forget(ch.id);
      return;
   }
   const raw = { ...ch, guild_id: guild };
   originals.set(ch.id, raw);
   return display(raw);
}

function guildPayload(guild) {
   if (!account || !Array.isArray(guild?.channels)) return;
   for (let i = 0; i < guild.channels.length; i++) {
      const row = receive(guild.channels[i], guild.id);
      if (row) guild.channels[i] = row;
   }
   voice(guild.voice_states, guild.id);
}

function emit(row) {
   if (suspended) return;
   try { phoenix.enqueue(phoenix.gateway.channelUpdate, row); }
   catch { phoenix.log.warn("Hidden Channels: local update unavailable; restart Discord."); }
}

// Recover only our exact local marker after an unclean shutdown. A channel
// called "No Access" on its own is never evidence of restricted access.
function cachedOriginal(ch, guild) {
   const rules = ch?.permission_overwrites;
   if (ch?.name !== "No Access" || rules?.length !== 2 || rules[0]?.id !== guild ||
      rules[0].type !== 0 || String(rules[0].deny) !== String(VIEW) || String(rules[0].allow) !== "0" ||
      rules[1]?.id !== account || rules[1].type !== 1 || String(rules[1].allow) !== String(VIEW) ||
      String(rules[1].deny) !== READ_ONLY) return ch;
   return { ...ch, flags: Number(ch.flags) | MASKED, name: "___hidden___",
      permission_overwrites: [rules[0]] };
}

function redraw() {
   for (const row of originals.values()) {
      if (!enabled(row.type)) clearCard(row.id);
      emit(display(row));
   }
}

// Limit startup work to the selected server. Live guild events cover the
// others; the watcher fills gaps when the user changes servers.
async function scan(notify = false) {
   const here = phoenix.here?.();
   if (suspended || stopped || scanning || !here?.guildId || !here.userId) return;
   if (account && here.userId !== account) return pause();
   account = here.userId;
   const token = epoch;
   const guild = here.guildId;
   scanning = true;
   changed.clear();
   try {
      const rows = await phoenix.stores.sql(
         "SELECT CAST(v AS TEXT) AS data FROM channels WHERE k GLOB ?",
         guild.padStart(20, "0") + ":*");
      if (token !== epoch || phoenix.here?.()?.userId !== account) return;
      for (const row of rows) {
         let ch;
         try { ch = cachedOriginal(JSON.parse(String(row.data)), guild); } catch { continue; }
         if (!masked(ch) || (ch.guild_id && ch.guild_id !== guild) ||
            changed.has(ch.id) || originals.has(ch.id)) continue;
         const raw = { ...ch, guild_id: guild };
         originals.set(ch.id, raw);
         if (enabled(raw.type)) emit(display(raw));
      }
      if (notify) {
         const count = [...originals.values()].filter(c => c.guild_id === guild).length;
         phoenix.ui.toast(`${count} No Access records in this server`);
      }
   } catch {
      phoenix.log.warn("Hidden Channels: cache unavailable; waiting for gateway data.");
   } finally {
      if (token === epoch) scanning = false;
   }
}

function info(ch) {
   const fields = [];
   if (voiceTypes.has(ch.type)) {
      const people = [...(callers.get(ch.id)?.values() || [])];
      fields.push({ name: `Connected · ${people.length}`, value: people.join("\n").slice(0, 1000)
         || "No participants reported by Discord." });
   }
   if (ch.parent_id) fields.push({ name: "Category ID", value: String(ch.parent_id) });
   fields.push({ name: "Created", value: new Date(Number(BigInt(ch.id) >> 22n) + 1420070400000)
      .toISOString().slice(0, 10) }, { name: "Channel ID", value: ch.id });
   return { title: `🔒 ${labels[ch.type]} · No Access`, color: 0x5865f2,
      description: "Discord has hidden this channel. Its name and contents are unavailable.", fields };
}

function voice(data, guild = undefined) {
   if (suspended || !data) return;
   if (Array.isArray(data)) {
      for (const state of data) voice(state, guild);
      return;
   }
   guild = data.guild_id || guild;
   if (Array.isArray(data.guilds)) for (const g of data.guilds) voice(g, g.id);
   voice(data.voice_states, guild);
   voice(data.updated_voice_states, guild);
   for (const removed of data.removed_voice_states || []) {
      voice({ user_id: removed.user_id || removed, channel_id: null }, guild);
   }
   const user = data.user_id;
   if (!user || !("channel_id" in data)) return;
   for (const [id, users] of callers) {
      if ((!guild || originals.get(id)?.guild_id === guild) && id !== data.channel_id) users.delete(user);
   }
   const id = data.channel_id;
   if (!originals.has(id)) return;
   if (!callers.has(id)) callers.set(id, new Map());
   const member = data.member;
   callers.get(id).set(user, member?.nick || member?.user?.global_name ||
      member?.user?.username || callers.get(id).get(user) || String(user));
}

// Install guards before registering any channel transformations.
phoenix.messages.onSend((_text, ctx) => {
   if (originals.has(ctx.channelId)) return false;
});
phoenix.gateway.onSend(4, state => {
   if (state.channel_id && originals.has(state.channel_id)) return false;
});
phoenix.discord.onRequest({ pathPrefix: "/channels/" }, req => {
   const path = req.path.split("?")[0];
   const id = path.split("/")[2];
   const ch = originals.get(id);
   if (!ch) return;
   if (req.method === "GET" && path === `/channels/${id}/messages`) {
      if (!cards.has(id) && enabled(ch.type)) {
         const token = epoch;
         cards.set(id, null);
         void phoenix.sleep(160).then(() => {
            const current = originals.get(id);
            if (token !== epoch || stopped || !current || cards.get(id) !== null) return;
            cards.set(id, phoenix.messages.addLocal(id, "", {
               guildId: current.guild_id, author: "Hidden Channels", embeds: [info(current)],
            }));
         }).catch(() => { if (epoch === token) cards.delete(id); });
      }
      return { response: { status: 200, body: [] } };
   }
   return false;
});

function clear() {
   epoch++;
   scanning = false;
   changed.clear();
   for (const id of cards.keys()) clearCard(id);
   originals.clear();
   callers.clear();
}

phoenix.onUnload(() => {
   stopped = true;
   for (const ch of originals.values()) emit(ch);
   clear();
});
// enqueue targets all open accounts; do not replay or restore a server's
// cached channel objects after discovering another connected account.
function pause() {
   if (suspended) return;
   suspended = true;
   clear();
   phoenix.ui.toast("Hidden Channels paused. Restart with one signed-in account.");
}
phoenix.onAccountSwitch(pause);

const gateway = phoenix.gateway;
if (!gateway.channelUpdate) throw new Error("Sunbird channel updates are unavailable");
for (const key of ["guildCreate", "initialGuild", "channelCreate", "channelUpdate"]) {
   if (!gateway[key]) continue;
   phoenix.hook(gateway[key], { before(data) {
      if (key.startsWith("channel")) return receive(data);
      guildPayload(data);
   } });
}
if (gateway.channelDelete) phoenix.on(gateway.channelDelete, ({ id }) => forget(id));
if (gateway.guildDelete) phoenix.on(gateway.guildDelete, ({ id }) => {
   for (const row of originals.values()) if (row.guild_id === id) forget(row.id);
});
for (const key of ["voiceStateUpdate", "voiceStateUpdateBatch", "passiveUpdateV2", "readySupplemental"]) {
   if (gateway[key]) phoenix.on(gateway[key], data => voice(data));
}
phoenix.on(gateway.ready, data => {
   const active = phoenix.here?.()?.userId || account;
   if (suspended) return;
   if (active && data.user?.id && data.user.id !== active) return pause();
   account = data.user?.id || account;
   const token = epoch;
   const guilds = /** @type {any} */ (data).guilds;
   if (Array.isArray(guilds)) {
      for (const guild of guilds) {
         if (!guild?.id || !account) continue;
         for (const ch of guild.channels || []) {
            receive(ch, guild.id);
         }
         voice(guild.voice_states, guild.id);
      }
   }
   // READY observers run before Phoenix commits the server list.
   void phoenix.sleep(2500).then(() => {
      if (epoch !== token) return;
      if (Array.isArray(guilds)) redraw();
      void scan();
   });
});

try {
   phoenix.ui.addMenuAction?.({
      target: "channel", label: "Hidden Channel Info",
      visible: ctx => originals.has(ctx.id),
      onPress(ctx) {
         const ch = originals.get(ctx.id);
         if (!ch) return;
         const details = info(ch);
         phoenix.ui.openPage({ title: details.title, sections: [
            { type: "text", text: details.description },
            ...details.fields.map(field => ({ type: /** @type {const} */ ("text"),
               title: field.name, text: field.value })),
         ] });
      },
   });
} catch { phoenix.log.warn("Hidden Channels: channel menu unavailable."); }

async function followServer() {
   let previous;
   while (!stopped && !suspended) {
      const guild = phoenix.here?.()?.guildId;
      if (guild !== previous && !scanning) {
         previous = guild;
         if (guild) await scan();
      }
      await phoenix.sleep(1800);
   }
}
void followServer();
