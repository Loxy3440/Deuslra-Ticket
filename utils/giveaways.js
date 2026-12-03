const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const db = require('./db');
const { msg: baseMsg } = require('./messages');
const { isStaff } = require('./permissions');
const { replyPrivate } = require('./replies');

// Çekilişler: kayıtlar db 'giveaways' anahtarında. ID = çekiliş mesajının ID'si.
const MAX_RECORDS = 300;
const MIN_MS = 10 * 1000;
const MAX_MS = 30 * 24 * 3600 * 1000;
const unix = ms => Math.floor(ms / 1000);

let state = null;
function data() {
  if (!state) { state = db.get('giveaways', null) || { items: {} }; if (!state.items) state.items = {}; }
  return state;
}
function save() {
  const ids = Object.keys(data().items);
  if (ids.length > MAX_RECORDS) {
    ids.sort((a, b) => (state.items[a].createdAt || 0) - (state.items[b].createdAt || 0));
    for (const id of ids.slice(0, ids.length - MAX_RECORDS)) if (state.items[id].status !== 'running') delete state.items[id];
  }
  db.set('giveaways', state);
}
const get = id => data().items[id] || null;
const list = () => Object.values(data().items).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
const running = () => list().filter(g => g.status === 'running');

// "1h30m", "2 saat", "45dk", "1d" -> milisaniye (anlaşılmazsa 0)
function parseDuration(text) {
  const s = String(text || '').toLowerCase().replace(/\s+/g, '');
  if (!s) return 0;
  const re = /(\d+)(saniye|saat|sa|sn|s|dakika|dk|m|h|gün|gun|g|d)/gy;
  const unit = { s: 1e3, sn: 1e3, saniye: 1e3, m: 6e4, dk: 6e4, dakika: 6e4, h: 36e5, sa: 36e5, saat: 36e5, d: 864e5, g: 864e5, gun: 864e5, 'gün': 864e5 };
  let total = 0, m, last = 0;
  while ((m = re.exec(s))) { total += Number(m[1]) * unit[m[2]]; last = re.lastIndex; }
  return last === s.length ? total : 0;
}

const okUrl = u => (/^https?:\/\/\S+$/i.test(String(u || '').trim()) ? String(u).trim().slice(0, 1000) : '');
function normExtra(x = {}) {
  return {
    description: String(x.description || '').trim().slice(0, 1500),
    thumbnailUrl: okUrl(x.thumbnailUrl), imageUrl: okUrl(x.imageUrl),
    pingName: String(x.pingName || '').trim().slice(0, 100),
    remindMinutes: Math.min(Math.max(parseInt(x.remindMinutes, 10) || 0, 0), 43200),
  };
}
// Şartlar: --tag X --durum Y --rol @rol --ses 30 --mesaj 50 --invite 2
function normConds(c = {}) {
  const n = (v, max) => Math.min(Math.max(parseInt(v, 10) || 0, 0), max);
  return {
    tag: String(c.tag || '').trim().slice(0, 40), status: String(c.status || '').trim().slice(0, 60),
    roleId: String(c.roleId || '').replace(/\D/g, '').slice(0, 25), voiceMinutes: n(c.voiceMinutes, 100000),
    messages: n(c.messages, 100000), invites: n(c.invites, 1000),
  };
}
const hasConds = c => Boolean(c && (c.tag || c.status || c.roleId || c.voiceMinutes || c.messages || c.invites));
function extractConds(rest) {
  const conds = {}, extra = {};
  const ekeys = { aciklama: 'description', açıklama: 'description', desc: 'description', description: 'description', thumb: 'thumbnailUrl', kucuk: 'thumbnailUrl', thumbnail: 'thumbnailUrl', resim: 'imageUrl', buyuk: 'imageUrl', image: 'imageUrl', bildirim: 'pingName', ping: 'pingName', hatirlat: 'remindMinutes', remind: 'remindMinutes' };
  const keys = { tag: 'tag', durum: 'status', status: 'status', rol: 'roleId', role: 'roleId', ses: 'voiceMinutes', voice: 'voiceMinutes', mesaj: 'messages', messages: 'messages', invite: 'invites', davet: 'invites' };
  const text = String(rest || '').replace(/--(\w+)\s+((?:(?!\s--\w).)*)/gs, (m, k, v) => { const lk = k.toLowerCase(); if (ekeys[lk]) { extra[ekeys[lk]] = v.trim(); return ''; } const key = keys[lk]; if (!key) return m; conds[key] = v.trim(); return ''; }).trim();
  return { text, conds: normConds(conds), extra: normExtra(extra) };
}

// ".gstart 1h 3 Ödül adı --invite 2" -> { ms, winners, prize, conds }
function parseStart(raw) {
  const { text: rest, conds, extra } = extractConds(raw);
  const parts = String(rest || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const ms = parseDuration(parts[0]);
  let winners = 1, from = 1;
  if (parts.length > 2 && /^\d{1,2}$/.test(parts[1])) { winners = Number(parts[1]); from = 2; }
  const prize = parts.slice(from).join(' ').slice(0, 200);
  if (!prize) return null;
  return { ms, winners: Math.min(Math.max(winners, 1), 20), prize, conds, extra };
}

const mentionList = ids => ids.map(id => `• <@${id}>`).join('\n');
function pick(pool, n) {
  const a = [...pool];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

function runningEmbed(config, g) {
  const m = k => baseMsg(config, k);
  const e = new EmbedBuilder().setColor(config.colors.main)
    .setTitle(`${m('gwRunningTitle')} · ${g.prize}`.slice(0, 256))
    .addFields(
      { name: m('gwFieldPrize'), value: g.prize.slice(0, 1000), inline: true },
      { name: m('gwFieldWinners'), value: String(g.winnersCount), inline: true },
      { name: m('gwFieldEnds'), value: `<t:${unix(g.endsAt)}:R> (<t:${unix(g.endsAt)}:f>)`, inline: true },
      { name: m('gwFieldHost'), value: `<@${g.hostId}>`, inline: true },
      { name: m('gwFieldEntries'), value: String(g.entries.length), inline: true },
    )
    .setFooter({ text: `ID: ${g.id} • ${config.brandName}` });
  if (g.description) e.setDescription(g.description); // açıklama sadece yazıldıysa görünür
  const thumb = g.thumbnailUrl || config.giveaways?.thumbnailUrl, image = g.imageUrl || config.giveaways?.imageUrl;
  if (thumb) e.setThumbnail(thumb);
  if (image) e.setImage(image);
  const lines = condLines(config, g.conds);
  if (lines.length) e.addFields({ name: m('gwFieldConds'), value: lines.join('\n').slice(0, 1024) });
  return e;
}
function condLines(config, c) {
  if (!hasConds(c)) return [];
  const m = (k, v) => baseMsg(config, k, v);
  return [c.tag && m('gwCondTag', { tag: c.tag }), c.status && m('gwCondStatus', { status: c.status }), c.roleId && m('gwCondRole', { role: `<@&${c.roleId}>` }),
    c.voiceMinutes && m('gwCondVoice', { n: c.voiceMinutes }), c.messages && m('gwCondMsg', { n: c.messages }), c.invites && m('gwCondInvite', { n: c.invites })].filter(Boolean);
}
const joinRow = (config, disabled = false) => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('gw-join').setLabel(baseMsg(config, 'gwJoinBtn').slice(0, 80)).setEmoji('🎉').setStyle(ButtonStyle.Primary).setDisabled(disabled),
)];
const resultRow = (config, id) => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`gw-claim:${id}`).setLabel(baseMsg(config, 'gwClaimBtn').slice(0, 80)).setEmoji('🎁').setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId(`gw-reroll:${id}`).setLabel(baseMsg(config, 'gwRerollBtn').slice(0, 80)).setEmoji('🔔').setStyle(ButtonStyle.Secondary),
)];

async function fetchChannel(client, id) { return client.channels.cache.get(id) || (await client.channels.fetch(id).catch(() => null)); }
async function tagOf(client, id) { return (await client.users.fetch(id).catch(() => null))?.username || id; }

// ---- Şart sayaçları (mesaj / ses / davet) ----
let saveTimer = null;
const touch = () => { if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; save(); }, 20000); }; // sık sayaç yazımını 20 sn'de bire indir
function countMessage(message) {
  if (!message.guild) return;
  for (const g of Object.values(data().items)) {
    if (g.status !== 'running' || !g.conds?.messages || g.guildId !== message.guild.id || message.createdTimestamp < g.createdAt) continue;
    g.msgCounts[message.author.id] = (g.msgCounts[message.author.id] || 0) + 1; touch();
  }
}
const voiceSessions = new Map(); // kullanıcı -> sesteyken başlangıç zamanı
function addVoice(userId, guildId, from, to) {
  for (const g of Object.values(data().items)) {
    if (g.status !== 'running' || !g.conds?.voiceMinutes || g.guildId !== guildId) continue;
    const ms = to - Math.max(from, g.createdAt);
    if (ms > 0) { g.voiceMs[userId] = (g.voiceMs[userId] || 0) + ms; touch(); }
  }
}
function voiceUpdate(oldS, newS) {
  const uid = newS.id || oldS.id, guildId = newS.guild?.id || oldS.guild?.id;
  if (!uid || newS.member?.user?.bot) return;
  if (oldS.channelId === newS.channelId) return;
  const s = voiceSessions.get(uid);
  if (s) { addVoice(uid, guildId, s.since, Date.now()); voiceSessions.delete(uid); }
  if (newS.channelId) voiceSessions.set(uid, { since: Date.now(), guildId });
}
function flushVoice() {
  const now = Date.now();
  for (const [uid, s] of voiceSessions) { addVoice(uid, s.guildId, s.since, now); s.since = now; }
}
function seedVoice(client) { // bot açılınca zaten seste olanları say
  for (const guild of client.guilds.cache.values()) for (const vs of guild.voiceStates.cache.values()) if (vs.channelId && !vs.member?.user?.bot) voiceSessions.set(vs.id, { since: Date.now(), guildId: guild.id });
}
async function inviteTotals(guild) {
  const list = await guild.invites.fetch().catch(() => null);
  if (!list) return null;
  const out = {};
  for (const inv of list.values()) if (inv.inviter) out[inv.inviter.id] = (out[inv.inviter.id] || 0) + (inv.uses || 0);
  return out;
}

// Kazananın şartları sağlayıp sağlamadığı -> { ok, fails: [yazı] }
async function evaluate({ client, config, g, userId, cache }) {
  const c = g.conds;
  if (!hasConds(c)) return { ok: true, fails: [] };
  const m = (k, v) => baseMsg(config, k, v);
  const guild = client.guilds?.cache?.get(g.guildId);
  const member = guild ? await (guild.members.cache.get(userId) ? guild.members.cache.get(userId) : guild.members.fetch(userId).catch(() => null)) : null;
  if (!member) return { ok: false, fails: [m('gwFailLeft')] };
  const fails = [];
  if (c.tag) {
    const names = [member.user?.username, member.user?.globalName, member.displayName, member.user?.primaryGuild?.tag].filter(Boolean).join(' ').toLowerCase();
    if (!names.includes(c.tag.toLowerCase())) fails.push(m('gwFailTag', { tag: c.tag }));
  }
  if (c.status) {
    const act = member.presence?.activities?.find(a => a.type === 4);
    if (!member.presence) fails.push(m('gwFailPresence'));
    else if (!String(act?.state || '').toLowerCase().includes(c.status.toLowerCase())) fails.push(m('gwFailStatus', { status: c.status }));
  }
  if (c.roleId && !member.roles?.cache?.has(c.roleId)) fails.push(m('gwFailRole'));
  if (c.voiceMinutes) { const have = Math.floor((g.voiceMs[userId] || 0) / 60000); if (have < c.voiceMinutes) fails.push(m('gwFailVoice', { have, need: c.voiceMinutes })); }
  if (c.messages) { const have = g.msgCounts[userId] || 0; if (have < c.messages) fails.push(m('gwFailMsg', { have, need: c.messages })); }
  if (c.invites) {
    cache.invites ||= { v: await inviteTotals(guild) };
    if (!cache.invites.v || !g.inviteBase) fails.push(m('gwFailInviteRead'));
    else { const have = Math.max((cache.invites.v[userId] || 0) - (g.inviteBase[userId] || 0), 0); if (have < c.invites) fails.push(m('gwFailInvite', { have, need: c.invites })); }
  }
  return { ok: !fails.length, fails };
}

// ---- Bildirim rolü (katılmayanları etiketlemek için) ----
const assigning = new Set();
async function assignAll(client, g) {
  const guild = client.guilds?.cache?.get(g.guildId);
  if (!guild || !g.pingRoleId || assigning.has(g.id)) return;
  assigning.add(g.id);
  try {
    const members = await guild.members.fetch();
    for (const mem of members.values()) {
      if (g.status !== 'running' || !g.pingRoleId) break;
      if (mem.user.bot || g.entries.includes(mem.id) || mem.roles.cache.has(g.pingRoleId)) continue; // katılanlara verilmez
      await mem.roles.add(g.pingRoleId, 'Çekiliş bildirim rolü').catch(() => null);
    }
    if (g.pingRoleId) { g.pingDone = true; save(); }
  } catch (err) { console.error('[ÇEKİLİŞ] bildirim rolü dağıtılamadı:', err.message); }
  finally { assigning.delete(g.id); }
}
async function dropPingRole(client, g) {
  const id = g.pingRoleId; if (!id) return;
  g.pingRoleId = ''; save();
  const guild = client.guilds?.cache?.get(g.guildId);
  await guild?.roles?.delete?.(id, 'Çekiliş bitti').catch(() => null);
}
// Rolü etiketleyerek katılmayanlara haber ver
async function ping({ client, config, id }) {
  const g = get(id);
  if (!g || g.status !== 'running') return { error: baseMsg(config, 'gwNotRunning') };
  if (!g.pingRoleId) return { error: baseMsg(config, 'gwNoPingRole') };
  const ch = await fetchChannel(client, g.channelId);
  if (!ch?.send) return { error: 'Kanal bulunamadı.' };
  await ch.send({ content: baseMsg(config, 'gwPingText', { role: `<@&${g.pingRoleId}>`, prize: g.prize, url: g.url || '', ends: `<t:${unix(g.endsAt)}:R>` }), allowedMentions: { roles: [g.pingRoleId] } });
  return { giveaway: g };
}
// Yeni gelen üye katılmadıysa bildirim rolünü alsın
async function memberJoined(member) {
  for (const g of running()) {
    if (g.guildId === member.guild.id && g.pingRoleId && !member.user.bot && !g.entries.includes(member.id)) await member.roles.add(g.pingRoleId, 'Çekiliş bildirim rolü').catch(() => null);
  }
}

async function start({ client, config, channel, hostId, ms, winners, prize, roleId, conds, extra }) {
  const x = normExtra(extra);
  if (!config.giveaways?.enabled) return { error: baseMsg(config, 'gwDisabled') };
  if (ms < MIN_MS || ms > MAX_MS) return { error: baseMsg(config, 'gwBadDuration') };
  if (!channel?.send) return { error: 'Kanal bulunamadı.' };
  const g = { id: '', channelId: channel.id, guildId: channel.guild?.id || '', prize, winnersCount: winners, hostId, hostTag: await tagOf(client, hostId), conds: normConds({ ...conds, roleId: conds?.roleId || roleId }), description: x.description, thumbnailUrl: x.thumbnailUrl, imageUrl: x.imageUrl, pingName: x.pingName, pingRoleId: '', msgCounts: {}, voiceMs: {}, verdict: {}, endsAt: Date.now() + ms, createdAt: Date.now(), status: 'running', entries: [], winners: [], winnerTags: {}, wonAt: {}, claims: {} };
  if (g.conds.invites) { g.inviteBase = await inviteTotals(channel.guild); if (!g.inviteBase) return { error: 'Davet şartı için botun "Sunucuyu Yönet" izni olmalı (davetleri okuyamıyorum).' }; }
  if (x.pingName) { // katılmayanları etiketlemek için herkese verilen, katılana alınan rol
    if (process.env.MEMBERS_INTENT !== 'true') return { error: baseMsg(config, 'gwPingNeedIntent') };
    const role = await channel.guild.roles.create({ name: x.pingName, mentionable: true, permissions: [], reason: `Çekiliş bildirim rolü: ${prize}` }).catch(err => ({ err }));
    if (!role || role.err) return { error: baseMsg(config, 'gwPingRoleFail', { error: role?.err?.message || '?' }) };
    g.pingRoleId = role.id;
    if (x.remindMinutes > 0) g.remindAt = Math.max(g.endsAt - x.remindMinutes * 60000, Date.now() + 30000);
  }
  const sent = await channel.send({ embeds: [runningEmbed(config, g)], components: joinRow(config) }).catch(err => ({ err }));
  if (!sent || sent.err) { await dropPingRole(client, g); return { error: `Çekiliş mesajı gönderilemedi: ${sent?.err?.message || 'bilinmeyen hata'}` }; }
  g.id = sent.id;
  data().items[g.id] = g; save();
  await sent.edit({ embeds: [runningEmbed(config, g)] }).catch(() => null); // ID'yi alt yazıya işle
  g.url = sent.url; save();
  if (g.pingRoleId) assignAll(client, g).catch(() => null); // arka planda herkese ver
  return { giveaway: g, url: sent.url };
}

// Katıl butonu: bas = katıl, tekrar bas = ayrıl
const editTimers = new Map();
async function handleJoin(interaction, config) {
  const g = get(interaction.message.id);
  if (!g || g.status !== 'running') return replyPrivate(interaction, baseMsg(config, 'gwNotRunning'));
  const i = g.entries.indexOf(interaction.user.id);
  if (i >= 0) g.entries.splice(i, 1); else g.entries.push(interaction.user.id);
  save();
  const note = replyPrivate(interaction, baseMsg(config, i >= 0 ? 'gwLeft' : 'gwJoined'));
  if (g.pingRoleId && interaction.member?.roles) await (i >= 0 ? interaction.member.roles.add(g.pingRoleId) : interaction.member.roles.remove(g.pingRoleId)).catch(() => null); // katıldıysa rol alınır, ayrıldıysa geri verilir
  clearTimeout(editTimers.get(g.id)); // çok katılım olunca mesajı her seferinde değil, 3 sn sonra bir kez güncelle
  editTimers.set(g.id, setTimeout(() => { editTimers.delete(g.id); interaction.message.edit({ embeds: [runningEmbed(config, g)] }).catch(() => null); }, 3000));
  return note;
}

async function postResult({ client, config, g, ids, header }) {
  const ch = await fetchChannel(client, g.channelId);
  if (!ch?.send) return null;
  const m = (k, v) => baseMsg(config, k, v);
  const mark = id => { const v = g.verdict?.[id]; return !v || v.ok ? `• <@${id}> ${hasConds(g.conds) ? m('gwWinOk') : ''}`.trim() : `• <@${id}> ${m('gwWinNo')} ${m('gwLoseNote', { reasons: v.fails.join(', ') })}`; };
  const anyOk = ids.some(id => !g.verdict?.[id] || g.verdict[id].ok);
  const body = [`${m('gwResultPrize')} \`${g.prize}\``, m('gwResultWinners'), ids.map(mark).join('\n'), '', anyOk ? m('gwResultText', { claimbtn: m('gwClaimBtn'), prize: g.prize }) : m('gwNoValid')].join('\n');
  const embed = new EmbedBuilder().setColor(config.colors.success).setTitle(m('gwResultTitle').slice(0, 256)).setDescription(body.slice(0, 4000))
    .setFooter({ text: `ID: ${g.id} • ${config.brandName} • ${m('gwResultFooter')}` });
  const content = `${header ? `${header}\n` : ''}${ids.map(id => `<@${id}>`).join(' ')}`.slice(0, 2000);
  const sent = await ch.send({ content, embeds: [embed], components: resultRow(config, g.id), allowedMentions: { users: ids } }).catch(() => null);
  if (sent) { g.resultMessageId = sent.id; g.resultUrl = sent.url; }
  return sent;
}

async function finish({ client, config, id }) {
  const g = get(id);
  if (!g || g.status !== 'running') return { error: baseMsg(config, 'gwNotRunning') };
  g.status = 'ended'; g.endedAt = Date.now();
  await dropPingRole(client, g);
  g.winners = pick(g.entries, g.winnersCount);
  for (const w of g.winners) { g.wonAt[w] = Date.now(); g.winnerTags[w] = await tagOf(client, w); }
  flushVoice();
  const cache = {};
  for (const w of g.winners) g.verdict[w] = await evaluate({ client, config, g, userId: w, cache });
  save();
  const ch = await fetchChannel(client, g.channelId);
  const orig = await ch?.messages?.fetch?.(g.id).catch(() => null);
  if (orig) {
    const e = EmbedBuilder.from(runningEmbed(config, g)).setColor(config.colors.warning).setTitle(`${baseMsg(config, 'gwEndedTitle')} · ${g.prize}`.slice(0, 256))
      .setDescription(g.winners.length ? g.winners.map(id => (g.verdict[id]?.ok === false ? `• <@${id}> ${baseMsg(config, 'gwWinNo')}` : `• <@${id}> ${hasConds(g.conds) ? baseMsg(config, 'gwWinOk') : ''}`.trim())).join('\n') : baseMsg(config, 'gwNoEntries'));
    await orig.edit({ embeds: [e], components: joinRow(config, true) }).catch(() => null);
  }
  if (!g.winners.length) { await ch?.send?.({ content: baseMsg(config, 'gwNoEntries'), allowedMentions: { parse: [] } }).catch(() => null); save(); return { giveaway: g }; }
  await postResult({ client, config, g, ids: g.winners });
  save();
  return { giveaway: g };
}

async function reroll({ client, config, id, count = 1 }) {
  const g = get(id);
  if (!g || g.status !== 'ended') return { error: baseMsg(config, 'gwNotRunning') };
  const pool = g.entries.filter(u => !g.winners.includes(u));
  if (!pool.length) return { error: baseMsg(config, 'gwNoCandidates') };
  const want = Math.min(Math.max(Number(count) || 1, 1), 20);
  flushVoice();
  const cache = {}, fresh = [];
  let checked = 0;
  for (const u of pick(pool, pool.length)) { // şartı sağlayanlar seçilir; sağlamayanlar atlanır (en fazla 80 kişi denenir)
    if (fresh.length >= want || ++checked > 80) break;
    const v = await evaluate({ client, config, g, userId: u, cache });
    if (v.ok) { fresh.push(u); g.verdict[u] = v; }
  }
  if (!fresh.length) return { error: baseMsg(config, 'gwNoCandidates') };
  for (const w of fresh) { g.winners.push(w); g.wonAt[w] = Date.now(); g.winnerTags[w] = await tagOf(client, w); }
  save();
  await postResult({ client, config, g, ids: fresh, header: baseMsg(config, 'gwRerolled', { winners: String(fresh.length) }) });
  save();
  return { giveaway: g, fresh };
}

async function cancel({ client, config, id }) {
  const g = get(id);
  if (!g || g.status !== 'running') return { error: baseMsg(config, 'gwNotRunning') };
  g.status = 'cancelled'; g.endedAt = Date.now(); save();
  await dropPingRole(client, g);
  const ch = await fetchChannel(client, g.channelId);
  const orig = await ch?.messages?.fetch?.(g.id).catch(() => null);
  if (orig) {
    const e = EmbedBuilder.from(runningEmbed(config, g)).setColor(config.colors.danger || config.colors.warning).setTitle(`${baseMsg(config, 'gwCancelledTitle')} · ${g.prize}`.slice(0, 256));
    await orig.edit({ embeds: [e], components: joinRow(config, true) }).catch(() => null);
  }
  return { giveaway: g };
}

function remove(id) { const g = get(id); if (!g) return false; delete data().items[id]; save(); return true; }

// "Ödülünü Al": sadece kazanan basabilir -> çekiliş kategorisinde ödül talebi (ticket) açılır
async function handleClaim(interaction, config, id) {
  const g = get(id);
  if (!g || g.status !== 'ended') return replyPrivate(interaction, baseMsg(config, 'gwNotRunning'));
  if (!g.winners.includes(interaction.user.id)) return replyPrivate(interaction, baseMsg(config, 'gwNotWinner'));
  const verdict = g.verdict?.[interaction.user.id];
  if (verdict && !verdict.ok) return replyPrivate(interaction, baseMsg(config, 'gwClaimCond', { reasons: verdict.fails.join(', ') }));
  const old = g.claims[interaction.user.id];
  if (old && interaction.guild.channels.cache.has(old)) return replyPrivate(interaction, baseMsg(config, 'gwClaimExists', { channel: `<#${old}>` }));
  const hours = config.giveaways?.claimHours ?? 72;
  if (hours > 0 && Date.now() - (g.wonAt[interaction.user.id] || g.endedAt || 0) > hours * 3600 * 1000) return replyPrivate(interaction, baseMsg(config, 'gwClaimExpired', { hours: String(hours) }));
  await interaction.deferReply({ ephemeral: true }).catch(() => null);
  const t = require('./tickets');
  const button = config.buttons.find(b => b.id === config.giveaways?.categoryId) || config.buttons[0];
  if (!button) return replyPrivate(interaction, 'Çekiliş ödül kategorisi bulunamadı (Panel > Kategoriler).');
  const mm = (k, v) => baseMsg(config, k, { user: `<@${interaction.user.id}>`, prize: g.prize, ...v });
  const embed = new EmbedBuilder().setColor(config.colors.success).setTitle(mm('gwTicketTitle').slice(0, 256)).setDescription(mm('gwTicketText').slice(0, 4000))
    .addFields(
      { name: mm('gwFieldPrize'), value: g.prize.slice(0, 1000), inline: true },
      { name: mm('gwTicketGiveaway'), value: g.resultUrl || g.url ? `[ID: ${g.id}](${g.resultUrl || g.url})` : `ID: ${g.id}`, inline: true },
      { name: mm('gwTicketWon'), value: `<t:${unix(g.wonAt[interaction.user.id] || g.endedAt || Date.now())}:R>`, inline: true },
    );
  const res = await t.openTicket({ guild: interaction.guild, user: interaction.user, config, button, bypassLimit: true, extraEmbeds: [embed], extraRecord: { giveaway: { id: g.id, prize: g.prize, url: g.resultUrl || g.url || '' } } });
  if (res.error) return replyPrivate(interaction, res.error);
  g.claims[interaction.user.id] = res.channel.id; save();
  return replyPrivate(interaction, baseMsg(config, 'gwClaimOpened', { channel: `${res.channel}` }));
}

async function handleReroll(interaction, config, id) {
  if (!isStaff(interaction.member, config)) return replyPrivate(interaction, baseMsg(config, 'gwStaffOnly'));
  await interaction.deferReply({ ephemeral: true }).catch(() => null);
  const res = await reroll({ client: interaction.client, config, id });
  return replyPrivate(interaction, res.error || baseMsg(config, 'gwRerolled', { winners: '1' }));
}

// Komutlar (yazıyla ve slash) ortak: metin döndürür
async function runCommand({ action, config, client, channel, member, user, rest }) {
  if (!config.giveaways?.enabled) return { text: baseMsg(config, 'gwDisabled') };
  if (!isStaff(member, config)) return { text: baseMsg(config, 'gwStaffOnly') };
  const arg = String(rest || '').trim().split(/\s+/).filter(Boolean);
  const latest = () => list().find(g => g.channelId === channel.id && g.status === (action === 'greroll' ? 'ended' : 'running')) || list().find(g => g.status === (action === 'greroll' ? 'ended' : 'running'));
  const pickId = () => (arg[0] && /^\d{5,}$/.test(arg[0]) ? arg[0] : latest()?.id);
  switch (action) {
    case 'gstart': {
      const p = parseStart(rest);
      if (!p) return { text: baseMsg(config, 'gwUsage', { usage: '.gstart <süre> <kazanan> <ödül> [--invite 2 --mesaj 50 --ses 30 --rol @rol --tag X --durum Y]' }) };
      if (!p.ms) return { text: baseMsg(config, 'gwBadDuration') };
      const res = await start({ client, config, channel, hostId: user.id, ms: p.ms, winners: p.winners, prize: p.prize, conds: p.conds, extra: p.extra });
      return { text: res.error || baseMsg(config, 'gwStarted', { url: res.url }) };
    }
    case 'gend': { const id = pickId(); if (!id) return { text: baseMsg(config, 'gwNotRunning') }; const r = await finish({ client, config, id }); return { text: r.error || '✅' }; }
    case 'greroll': { const id = pickId(); if (!id) return { text: baseMsg(config, 'gwNotRunning') }; const n = /^\d{1,2}$/.test(arg[arg[0] && /^\d{5,}$/.test(arg[0]) ? 1 : 0] || '') ? Number(arg[arg[0] && /^\d{5,}$/.test(arg[0]) ? 1 : 0]) : 1; const r = await reroll({ client, config, id, count: n }); return { text: r.error || '✅' }; }
    case 'gcancel': { const id = pickId(); if (!id) return { text: baseMsg(config, 'gwNotRunning') }; const r = await cancel({ client, config, id }); return { text: r.error || baseMsg(config, 'gwCancelled') }; }
    case 'gping': { const id = pickId(); if (!id) return { text: baseMsg(config, 'gwNotRunning') }; const r = await ping({ client, config, id }); return { text: r.error || baseMsg(config, 'gwPinged') }; }
    case 'glist': {
      const rows = running();
      if (!rows.length) return { text: baseMsg(config, 'gwListEmpty') };
      return { text: rows.slice(0, 15).map(g => `**${g.prize}** · ID \`${g.id}\` · <#${g.channelId}> · ${g.entries.length} katılımcı · <t:${unix(g.endsAt)}:R>`).join('\n') };
    }
    default: return { text: '' };
  }
}

// Süresi dolan çekilişleri bitirir. Birden fazla bot kopyası çalışsa da biri işler (claimOnce).
let timer = null;
function startGiveawayWatcher(client) {
  if (timer) return;
  seedVoice(client);
  const tick = async () => {
    const { readConfig } = require('./config');
    const config = readConfig();
    for (const g of running()) {
      if (g.pingRoleId && !g.pingDone) assignAll(client, g).catch(() => null); // yeniden başlatma sonrası dağıtıma devam
      if (g.remindAt && !g.reminded && g.pingRoleId && Date.now() >= g.remindAt && g.endsAt > Date.now() && await db.claimOnce(`gwrem:${g.id}`)) { g.reminded = true; save(); await ping({ client, config, id: g.id }).catch(() => null); }
      if (g.endsAt > Date.now()) continue;
      if (!(await db.claimOnce(`gwend:${g.id}`))) continue;
      await finish({ client, config, id: g.id }).catch(err => console.error('[ÇEKİLİŞ] bitirilemedi:', err.message));
    }
  };
  timer = setInterval(() => tick().catch(() => null), 15000);
  setTimeout(() => tick().catch(() => null), 3000);
}

// Siteye / panele giden sade görünüm
const view = g => ({
  id: g.id, prize: g.prize, status: g.status, winnersCount: g.winnersCount, entries: g.entries.length,
  endsAt: g.endsAt, endedAt: g.endedAt || 0, hostTag: g.hostTag || '', channelId: g.channelId, url: g.url || '',
  conds: g.conds || {}, hasPingRole: Boolean(g.pingRoleId), winners: g.winners.map(id => ({ id, tag: g.winnerTags?.[id] || id, ok: g.verdict?.[id]?.ok !== false, claimed: Boolean(g.claims?.[id]) })),
});

module.exports = { ping, memberJoined, normExtra, countMessage, voiceUpdate, normConds, parseDuration, parseStart, list, running, get, start, finish, reroll, cancel, remove, handleJoin, handleClaim, handleReroll, runCommand, startGiveawayWatcher, view };
