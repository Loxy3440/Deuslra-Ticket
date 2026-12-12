// /dm ve /dmall: sade mesaj (embed yok), isteğe bağlı dosya, isteğe bağlı zamanlama ("2h" sonra veya "21:30").
const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const db = require('./db');
const { isStaff } = require('./permissions');

const FILE_MAX = 8 * 1024 * 1024, MAX_DELAY = 30 * 86400e3, GAP = 1200, DRAFT_TTL = 15 * 60e3;
const fkey = id => `dmfile:${id}`;
const active = new Set();
const replyOf = new Map(); // iş id -> komutun yapıldığı etkileşim (sonuç oraya yazılsın)
let lastErr = '';
let timer = null;

const load = async () => { const d = (await db.reload('dmjobs')) || db.get('dmjobs', null) || {}; if (!d.items) d.items = {}; return d; };
async function mutate(fn) { const d = await load(); const r = fn(d.items); db.set('dmjobs', d); return r; }
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

// "" -> şimdi, "2h" / "30m" / "1d" -> süre sonra, "21:30" -> Türkiye saatiyle bir sonraki 21:30. Döner: ms (zaman damgası) veya null (geçersiz)
function parseWhen(text) {
  const t = String(text || '').trim();
  if (!t) return Date.now();
  let m = /^(\d{1,2})[:.](\d{2})$/.exec(t);
  if (m && +m[1] < 24 && +m[2] < 60) {
    const now = Date.now(), tr = new Date(now + 3 * 3600e3); // Türkiye UTC+3 (yaz saati yok)
    let at = Date.UTC(tr.getUTCFullYear(), tr.getUTCMonth(), tr.getUTCDate(), +m[1], +m[2]) - 3 * 3600e3;
    if (at <= now) at += 86400e3;
    return at;
  }
  const ms = require('./giveaways').parseDuration(t);
  return ms > 0 && ms <= MAX_DELAY ? Date.now() + ms : null;
}
const when = ms => `<t:${Math.floor(ms / 1000)}:f> (<t:${Math.floor(ms / 1000)}:R>)`;

async function downloadFile(att) {
  if (!att) return { file: null };
  if (att.size > FILE_MAX) return { error: `Dosya en fazla ${FILE_MAX / 1024 / 1024} MB olabilir.` };
  try {
    const r = await fetch(att.url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > FILE_MAX) return { error: `Dosya en fazla ${FILE_MAX / 1024 / 1024} MB olabilir.` };
    return { file: { name: String(att.name || 'dosya').slice(0, 80), size: buf.length, buf } };
  } catch { return { error: 'Dosya indirilemedi, tekrar dene.' }; }
}
const cleanText = t => String(t || '').replace(/\\n/g, '\n').slice(0, 2000);
const fill = (t, user, guild) => t.replace(/\{isim\}/gi, user?.globalName || user?.username || '').replace(/\{sunucu\}/gi, guild?.name || '');

// İş kaydı oluşturur (draft: onay bekler, scheduled: zamanı bekler)
async function createJob({ kind, status, interaction, content, file, runAt, userId = '', roleId = '' }) {
  const id = newId();
  if (file) await db.putBlob(fkey(id), { name: file.name, b64: file.buf.toString('base64'), createdAt: Date.now() });
  await mutate(items => {
    items[id] = { id, kind, status, createdBy: interaction.user.id, createdAt: Date.now(), runAt, channelId: interaction.channelId || '', guildId: interaction.guildId || '', userId, roleId, content, file: file ? { name: file.name, size: file.size } : null, lastId: '0', stats: { sent: 0, closed: 0, failed: 0, total: 0 } };
    for (const [k, j] of Object.entries(items)) { if ((j.status === 'draft' && Date.now() - j.createdAt > DRAFT_TTL) || (['done', 'cancelled', 'failed'].includes(j.status) && Date.now() - (j.finishedAt || j.createdAt) > 7 * 86400e3)) { delete items[k]; if (j.file) db.delBlob(fkey(k)).catch(() => null); } }
  });
  return id;
}

async function payload(job, user, guild) {
  const out = { allowedMentions: { parse: [] } };
  const text = fill(job.content || '', user, guild);
  if (text) out.content = text;
  if (job.file) { const b = await db.getBlob(fkey(job.id)); if (b?.b64) out.files = [new AttachmentBuilder(Buffer.from(b.b64, 'base64'), { name: b.name || job.file.name })]; }
  return out;
}
// Üyeleri alır: önbellek doluysa onu kullanır (art arda fetch Discord'da zaman aşımına düşebiliyor), değilse uzun süreli fetch dener
async function getMembers(guild) {
  if (guild.members.cache.size >= Math.max(2, (guild.memberCount || 0) * 0.98)) return { members: guild.members.cache };
  try { return { members: await guild.members.fetch({ time: 120000 }) }; } catch (err) {
    if (guild.members.cache.size > 1) return { members: guild.members.cache, partial: true, err: err.message };
    return { err: err.code === 'GuildMembersTimeout' ? 'Discord üyeleri zamanında göndermedi, biraz sonra tekrar dene' : err.message };
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Tek kullanıcıya gönder. Döner: 'sent' | 'closed' | 'failed'
async function sendTo(user, out) {
  for (let i = 0; i < 2; i++) {
    try { await user.send(out); return 'sent'; } catch (err) {
      if (err.code === 50007) return 'closed';
      if (err.code === 40003 && i === 0) { await sleep(30000); continue; } // çok hızlı DM açılıyor: bekle, bir kez daha dene
      lastErr = `${err.code || ''} ${err.message || ''}`.trim();
      return 'failed';
    }
  }
  return 'failed';
}

// Sonuç önce komutun yazıldığı yere (gizli cevap), olmazsa kanala (etiketle), o da olmazsa DM'e yazılır
async function report(client, job, text) {
  const it = replyOf.get(job.id); replyOf.delete(job.id);
  if (it && Date.now() - job.createdAt < 13 * 60e3) { const ok = await it.followUp({ content: text, ephemeral: true, allowedMentions: { parse: [] } }).then(() => true).catch(() => false); if (ok) return; }
  const ch = job.channelId ? await client.channels.fetch(job.channelId).catch(() => null) : null;
  if (ch?.send && await ch.send({ content: `<@${job.createdBy}> ${text}`, allowedMentions: { users: [job.createdBy] } }).then(() => true).catch(() => false)) return;
  const u = await client.users.fetch(job.createdBy).catch(() => null);
  if (u) await u.send({ content: text, allowedMentions: { parse: [] } }).catch(() => null);
}
const patch = (id, fn) => mutate(items => { if (items[id]) fn(items[id]); return items[id]; });

async function runJob(client, id) {
  if (active.has(id)) return;
  active.add(id);
  try {
    let job = (await load()).items[id];
    if (!job || !['scheduled', 'running'].includes(job.status)) return;
    job = await patch(id, j => { j.status = 'running'; j.hb = Date.now(); j.startedAt ||= Date.now(); });
    const guild = job.guildId ? client.guilds.cache.get(job.guildId) : null;
    if (job.kind === 'dm') {
      const user = await client.users.fetch(job.userId).catch(() => null);
      const res = user ? await sendTo(user, await payload(job, user, guild)) : 'failed';
      await patch(id, j => { j.status = 'done'; j.finishedAt = Date.now(); j.stats = { sent: res === 'sent' ? 1 : 0, closed: res === 'closed' ? 1 : 0, failed: res === 'failed' ? 1 : 0, total: 1 }; });
      await report(client, job, res === 'sent' ? `✅ DM gönderildi: <@${job.userId}>` : res === 'closed' ? `⚠️ <@${job.userId}> DM'lerini kapatmış, mesaj gitmedi.` : `❌ <@${job.userId}> kişisine DM gönderilemedi (${lastErr || 'bilinmeyen hata'}).`);
      return;
    }
    if (!guild) { await patch(id, j => { j.status = 'failed'; j.finishedAt = Date.now(); }); return report(client, job, '❌ DM gönderimi başlatılamadı: sunucu bulunamadı.'); }
    const got = await getMembers(guild), all = got.members;
    if (!all) { await patch(id, j => { j.status = 'failed'; j.finishedAt = Date.now(); }); return report(client, job, `❌ Üyeler alınamadı: ${got.err}. (Intent'ler açıksa genelde birkaç dakika sonra tekrar denemek yeter.)`); }
    const ids = [...all.values()].filter(m => !m.user.bot && (!job.roleId || m.roles.cache.has(job.roleId))).map(m => m.id).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    const total = ids.length;
    const todo = ids.filter(x => BigInt(x) > BigInt(job.lastId || '0'));
    await patch(id, j => { j.stats.total = total; });
    let n = 0;
    for (const uid of todo) {
      if (n % 15 === 0) { const cur = (await load()).items[id]; if (!cur || cur.status === 'cancelled') return report(client, job, `🚫 DM gönderimi iptal edildi (${cur?.stats?.sent || 0} kişiye gitmişti).`); await patch(id, j => { j.hb = Date.now(); }); }
      const m = all.get(uid);
      const res = await sendTo(m.user, await payload(job, m.user, guild));
      n++;
      await patch(id, j => { j.lastId = uid; j.stats[res === 'sent' ? 'sent' : res === 'closed' ? 'closed' : 'failed']++; });
      await sleep(GAP);
    }
    const fin = await patch(id, j => { j.status = 'done'; j.finishedAt = Date.now(); });
    await report(client, job, `✅ DM gönderimi bitti: **${fin.stats.sent}** gönderildi · **${fin.stats.closed}** DM'i kapalı · **${fin.stats.failed}** başarısız (toplam ${total}).`);
  } catch (err) {
    console.error('[DM] iş hatası:', err.message);
  } finally { active.delete(id); }
}

function startWatcher(client) {
  if (timer) return;
  const tick = async () => {
    const { items } = await load();
    for (const j of Object.values(items)) {
      if (active.has(j.id)) continue;
      const due = j.status === 'scheduled' && j.runAt <= Date.now();
      const stale = j.status === 'running' && Date.now() - (j.hb || 0) > 90e3; // kopya düştüyse kaldığı yerden sürer
      if (!due && !stale) continue;
      if (!(await db.claimOnce(`dmjob:${j.id}:${j.status}:${Math.floor(Date.now() / 120e3)}`))) continue;
      runJob(client, j.id);
    }
  };
  timer = setInterval(() => tick().catch(() => null), 15000);
  setTimeout(() => tick().catch(() => null), 5000);
}

// ---------- Slash komutları ----------
const noStaff = interaction => interaction.reply({ content: 'Bu komutu sadece yetkililer kullanabilir.', ephemeral: true });
async function prepare(interaction, config) {
  if (!isStaff(interaction.member, config)) { await noStaff(interaction); return null; }
  await interaction.deferReply({ ephemeral: true });
  const content = cleanText(interaction.options.getString('mesaj'));
  const att = interaction.options.getAttachment('dosya');
  if (!content.trim() && !att) { await interaction.editReply('Mesaj yaz veya dosya ekle (ya da ikisi).'); return null; }
  const runAt = parseWhen(interaction.options.getString('zaman'));
  if (runAt == null) { await interaction.editReply('Zaman anlaşılmadı. Örnekler: `30m`, `2h`, `1d` ya da Türkiye saatiyle `21:30`. Boş bırakırsan hemen gider.'); return null; }
  const d = await downloadFile(att);
  if (d.error) { await interaction.editReply(d.error); return null; }
  return { content, file: d.file, runAt, later: runAt > Date.now() + 5000 };
}
async function cmdDm(interaction, config) {
  const p = await prepare(interaction, config); if (!p) return;
  const user = interaction.options.getUser('kullanici', true);
  if (user.bot) return interaction.editReply('Botlara DM atılamaz.');
  const id = await createJob({ kind: 'dm', status: 'scheduled', interaction, content: p.content, file: p.file, runAt: p.later ? p.runAt : Date.now(), userId: user.id });
  if (p.later) return interaction.editReply(`⏰ <@${user.id}> kişisine DM planlandı: ${when(p.runAt)}\nİptal için \`/dmplan\`.`);
  await interaction.editReply(`📨 <@${user.id}> kişisine DM gönderiliyor…`);
  replyOf.set(id, interaction);
  runJob(interaction.client, id);
}
async function cmdDmAll(interaction, config) {
  if (process.env.GUILD_MEMBERS_INTENT !== 'true' && isStaff(interaction.member, config)) return interaction.reply({ content: 'Herkese DM için `.env`/Render\'da `GUILD_MEMBERS_INTENT=true` olmalı ve Developer Portal > Bot > "Server Members Intent" açık olmalı.', ephemeral: true });
  const p = await prepare(interaction, config); if (!p) return;
  const role = interaction.options.getRole('rol');
  const got = await getMembers(interaction.guild), members = got.members;
  if (!members) return interaction.editReply(`Üyeler alınamadı: ${got.err}`);
  const count = [...members.values()].filter(m => !m.user.bot && (!role || m.roles.cache.has(role.id))).length;
  if (!count) return interaction.editReply('Bu kritere uyan üye yok.');
  const id = await createJob({ kind: 'dmall', status: 'draft', interaction, content: p.content, file: p.file, runAt: p.later ? p.runAt : Date.now(), roleId: role?.id || '' });
  const mins = Math.ceil(count * GAP / 60000);
  const preview = fill(p.content, interaction.user, interaction.guild);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`dm-ok:${id}`).setLabel(p.later ? 'Planla' : 'Gönder').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`dm-no:${id}`).setLabel('Vazgeç').setStyle(ButtonStyle.Secondary));
  return interaction.editReply({ content: `**${count}** kişiye${role ? ` (<@&${role.id}>)` : ''} DM ${p.later ? `${when(p.runAt)} zamanında` : 'hemen'} gönderilecek (≈ ${mins} dk sürer; botlar atlanır, DM'i kapalılara gitmez).${p.file ? `\n📎 ${p.file.name}` : ''}\n\n**Önizleme:**\n${preview.slice(0, 1200) || '—'}`, components: [row], allowedMentions: { parse: [] } });
}
async function handleButton(interaction, config, kind, id) {
  if (!isStaff(interaction.member, config)) return interaction.reply({ content: 'Bu işlemi sadece yetkililer yapabilir.', ephemeral: true });
  const job = (await load()).items[id];
  if (kind === 'no') { await patch(id, j => { j.status = 'cancelled'; j.finishedAt = Date.now(); }); return interaction.update({ content: '🚫 Vazgeçildi.', components: [] }); }
  if (kind === 'cancel') {
    if (!job || !['scheduled', 'running', 'draft'].includes(job.status)) return interaction.reply({ content: 'Bu iş zaten bitmiş ya da yok.', ephemeral: true });
    await patch(id, j => { j.status = 'cancelled'; j.finishedAt = Date.now(); });
    return interaction.update({ content: '🚫 İptal edildi (çalışıyorsa birkaç saniye içinde durur).', components: [] });
  }
  if (!job || job.status !== 'draft') return interaction.update({ content: 'Bu onayın süresi dolmuş. Komutu tekrar yaz.', components: [] });
  const later = job.runAt > Date.now() + 5000;
  await patch(id, j => { j.status = 'scheduled'; if (!later) j.runAt = Date.now(); });
  await interaction.update({ content: later ? `⏰ Planlandı: ${when(job.runAt)}. İptal için \`/dmplan\`.` : '📨 Gönderim başladı. Bitince sana DM ile rapor gelecek (iptal: `/dmplan`).', components: [] });
  if (!later && await db.claimOnce(`dmjob:${id}:scheduled:start`)) { replyOf.set(id, interaction); runJob(interaction.client, id); }
}
async function cmdPlan(interaction, config) {
  if (!isStaff(interaction.member, config)) return noStaff(interaction);
  const jobs = Object.values((await load()).items).filter(j => ['scheduled', 'running'].includes(j.status)).sort((a, b) => a.runAt - b.runAt).slice(0, 5);
  if (!jobs.length) return interaction.reply({ content: 'Bekleyen ya da çalışan DM işi yok.', ephemeral: true });
  const lines = jobs.map((j, i) => `**${i + 1}.** ${j.kind === 'dm' ? `<@${j.userId}>` : `herkes${j.roleId ? ` (<@&${j.roleId}>)` : ''}`} · ${j.status === 'running' ? `🟢 gidiyor (${j.stats.sent}/${j.stats.total})` : when(j.runAt)} · ${(j.content || '').slice(0, 60).replace(/\n/g, ' ') || `📎 ${j.file?.name}`}`);
  const row = new ActionRowBuilder().addComponents(...jobs.map((j, i) => new ButtonBuilder().setCustomId(`dm-cancel:${j.id}`).setLabel(`${i + 1}. iptal`).setStyle(ButtonStyle.Secondary)));
  return interaction.reply({ content: lines.join('\n'), components: [row], ephemeral: true, allowedMentions: { parse: [] } });
}

module.exports = { parseWhen, startWatcher, cmdDm, cmdDmAll, cmdPlan, handleButton, runJob };
