const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { ConfigError, readConfig, writeConfig, getGuildId, parseTicket } = require('./config');
const store = require('./store');
const tickets = require('./tickets');
const { publishPanel } = require('./panel');
const { runDiagnostics } = require('./diagnostics');
const { resolveMediaUrl } = require('./media');
const { MESSAGE_DEFS, SITE_DEFS } = require('./messages');
const { ACTIONS, PERMISSIONS, DEFAULT_COMMANDS } = require('./commandDefs');
const { VAR_DOCS } = require('./variables');

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function getGuild(client) {
  const id = getGuildId(readConfig());
  return (id && client.guilds.cache.get(id)) || client.guilds.cache.first() || null;
}

function needGuild(client) {
  const guild = client.isReady() ? getGuild(client) : null;
  if (!guild) throw new ApiError(503, 'Bot henüz bir sunucuya bağlı değil. Token ve sunucu ID\'sini kontrol et.');
  return guild;
}

// Canlı sayım: kanal konusundan okunur; bot hazır değilse kayıt dosyasına düşer.
function liveCounts(client) {
  const guild = client.isReady() ? getGuild(client) : null;
  const saved = store.stats();
  if (!guild) return { open: saved.open, closed: saved.closed, total: saved.total };
  let open = 0; let closed = 0;
  for (const ch of guild.channels.cache.values()) {
    const t = parseTicket(ch);
    if (!t) continue;
    if (t.status === 'open') open++; else closed++;
  }
  return { open, closed, total: Math.max(saved.total, open + closed) };
}

// Herkese açık site için: sadece zararsız bilgiler (kategori adları, panel yazısı, sayılar)
// Siteye giden çekiliş verisi (herkese açık: kullanıcı ID'leri ve Discord linkleri gönderilmez)
function siteGiveaways(cfg, guild) {
  if (!cfg.giveaways.enabled || !cfg.giveaways.showOnSite) return null;
  const o = cfg.giveaways.site;
  const roles = {};
  const item = g => {
    const v = gw.view(g);
    delete v.url;
    v.channelName = guild?.channels.cache.get(g.channelId)?.name || '';
    for (const id of g.requirements?.roleIds || []) roles[id] = guild?.roles.cache.get(id)?.name || 'rol';
    v.winners = cfg.giveaways.showWinnersOnSite ? v.winners.filter(w => !w.disq).map(w => ({ tag: w.tag, claimed: w.claimed })) : [];
    if (!o.requirements) v.requirements = null;
    if (!o.host) v.hostTag = '';
    if (!o.channel) v.channelName = '';
    return v;
  };
  const all = gw.list();
  const run = gw.running();
  const ended = all.filter(g => g.status === 'ended');
  return {
    running: run.slice(0, o.maxRunning).map(item),
    ended: ended.slice(0, o.maxEnded).map(item),
    cancelled: o.showCancelled ? all.filter(g => g.status === 'cancelled').slice(0, 6).map(item) : [],
    roles, options: o, claimHours: cfg.giveaways.claimHours, showWinners: cfg.giveaways.showWinnersOnSite,
    totals: { running: run.length, ended: ended.length, entries: run.reduce((n, g) => n + g.entries.length, 0) },
  };
}

function publicStats(client) {
  const cfg = readConfig();
  const ready = client.isReady();
  const guild = ready ? getGuild(client) : null;
  const panelUrl = guild && cfg.panel.channelId ? `https://discord.com/channels/${guild.id}/${cfg.panel.channelId}` : '';
  return {
    ready,
    brand: cfg.brandName,
    bot: ready ? { tag: client.user.username, avatar: client.user.displayAvatarURL({ size: 128 }) } : null,
    guild: guild ? { name: guild.name, icon: guild.iconURL({ size: 128 }), members: guild.memberCount } : null,
    tickets: liveCounts(client),
    ping: ready ? Math.round(client.ws.ping) : null,
    uptime: Math.floor(process.uptime()),
    now: Date.now(),
    panelUrl,
    panel: {
      style: cfg.panel.style, placeholder: cfg.panel.placeholder, title: cfg.panel.title,
      description: cfg.panel.description, color: cfg.panel.color, footer: cfg.panel.footer,
    },
    site: cfg.site,
    categories: cfg.buttons.map(b => ({ id: b.id, label: b.label, emoji: b.emoji, description: b.description, color: b.color, hidden: b.hidden, giveaway: cfg.giveaways.enabled && b.id === cfg.giveaways.categoryId })),
    giveaways: siteGiveaways(cfg, guild),
  };
}

function findTicketChannel(client, channelId) {
  const guild = needGuild(client);
  const channel = guild.channels.cache.get(String(channelId || ''));
  if (!channel || !parseTicket(channel)) throw new ApiError(404, 'Ticket kanalı bulunamadı (silinmiş olabilir).');
  return channel;
}

const TRZ = 'Europe/Istanbul';
const hourOf = ms => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TRZ, hour: '2-digit', hour12: false }).format(new Date(ms))) % 24;
const dayKey = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TRZ }).format(new Date(ms)); // YYYY-MM-DD
const weekdayOf = ms => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: TRZ, weekday: 'short' }).format(new Date(ms)));
const avg = a => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : 0);

function computeStats(all) {
  const recs = all.filter(t => t.status !== 'deleted' || t.createdAt);
  const closed = recs.filter(t => t.closedAt && t.createdAt && t.closedAt >= t.createdAt);
  const rated = recs.filter(t => t.rating);
  const res = t => (t.closedAt - t.createdAt) / 60000; // dakika
  const group = (keyFn, labelFn) => {
    const m = new Map();
    for (const t of recs) { const k = keyFn(t); if (!k) continue; (m.get(k) || m.set(k, { label: labelFn(t), items: [] }).get(k)).items.push(t); }
    return [...m.values()].map(({ label, items }) => {
      const c = items.filter(t => t.closedAt && t.createdAt);
      return { label, count: items.length, closed: c.length, avgResolutionMin: Math.round(avg(c.map(res))), avgRating: avg(items.filter(t => t.rating).map(t => t.rating)), ratings: items.filter(t => t.rating).length };
    }).sort((a, b) => b.count - a.count);
  };
  const today = Date.now();
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(dayKey(today - i * 86400000));
  const opened = Object.fromEntries(days.map(d => [d, 0])); const closedBy = { ...opened };
  const byHour = Array(24).fill(0); const byWeekday = Array(7).fill(0); // Pzt..Paz
  for (const t of recs) {
    if (!t.createdAt) continue;
    byHour[hourOf(t.createdAt)]++;
    byWeekday[(weekdayOf(t.createdAt) + 6) % 7]++;
    const d = dayKey(t.createdAt); if (d in opened) opened[d]++;
    if (t.closedAt) { const c = dayKey(t.closedAt); if (c in closedBy) closedBy[c]++; }
  }
  return {
    total: recs.length,
    open: recs.filter(t => t.status === 'open').length,
    closed: recs.filter(t => t.status === 'closed').length,
    avgRating: avg(rated.map(t => t.rating)), ratings: rated.length,
    ratingDist: [1, 2, 3, 4, 5].map(n => rated.filter(t => t.rating === n).length),
    avgResolutionMin: Math.round(avg(closed.map(res))),
    byStaff: group(t => t.claimedBy, t => t.claimedByTag || t.claimedBy),
    byCategory: group(t => t.buttonId || t.buttonLabel, t => t.buttonLabel || t.buttonId),
    unclaimed: recs.filter(t => t.status === 'open' && !t.claimedBy).length,
    byHour, byWeekday,
    daily: days.map(d => ({ day: d, opened: opened[d], closed: closedBy[d] })),
  };
}

const gw = require('./giveaways');
const handlers = {
  'GET config': async () => readConfig(),

  'POST config': async (client, body) => {
    try {
      // Tenor/Giphy sayfa linklerini doğrudan GIF adresine çevir
      const data = body && typeof body === 'object' ? body : {};
      if (data.panel) {
        data.panel.imageUrl = await resolveMediaUrl(data.panel.imageUrl, 'Büyük görsel');
        data.panel.thumbnailUrl = await resolveMediaUrl(data.panel.thumbnailUrl, 'Küçük görsel');
      }
      if (data.ticketEmbed) {
        data.ticketEmbed.imageUrl = await resolveMediaUrl(data.ticketEmbed.imageUrl, 'Talep içi büyük görsel');
        data.ticketEmbed.thumbnailUrl = await resolveMediaUrl(data.ticketEmbed.thumbnailUrl, 'Talep içi küçük görsel');
      }
      return { ok: true, config: writeConfig(data), message: 'Ayarlar kaydedildi.' };
    }
    catch (err) { if (err instanceof ConfigError) throw new ApiError(400, err.message); throw err; }
  },

  // Mesajlar ve site yazılarının listesi (panelde otomatik form olarak çizilir)
  'GET schema': async () => ({
    messages: MESSAGE_DEFS, site: SITE_DEFS, vars: VAR_DOCS, actions: ACTIONS, permissions: PERMISSIONS, defaultCommands: DEFAULT_COMMANDS,
    intentOn: process.env.MESSAGE_CONTENT_INTENT === 'true', // yazıyla komutlar için şart
    presenceOn: process.env.USE_PRESENCE === 'true', // çekiliş "durum" şartı için
    membersOn: process.env.GUILD_MEMBERS_INTENT === 'true', // çekiliş "davet" şartı için
  }),

  'GET meta': async client => {
    const guild = client.isReady() ? getGuild(client) : null;
    if (!guild) return { connected: false, channels: [], categories: [], roles: [] };
    const all = [...guild.channels.cache.values()];
    const byPos = (a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0);
    return {
      connected: true,
      guild: { id: guild.id, name: guild.name },
      channels: all.filter(c => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
        .sort(byPos).map(c => ({ id: c.id, name: c.name, parent: c.parent?.name || '' })),
      categories: all.filter(c => c.type === ChannelType.GuildCategory).sort(byPos).map(c => ({ id: c.id, name: c.name })),
      roles: [...guild.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position).map(r => ({ id: r.id, name: r.name, color: r.hexColor })),
    };
  },

  // Kurulum kontrol listesi: bot bağlı mı, izinler tam mı, panel gönderildi mi...
  'GET diagnostics': async client => {
    const guild = client.isReady() ? getGuild(client) : null;
    return runDiagnostics({ client, guild, config: readConfig() });
  },

  'GET tickets': async client => {
    const guild = client.isReady() ? getGuild(client) : null;
    const rated = store.list().filter(t => t.rating);
    return {
      counts: { ...liveCounts(client), ratings: rated.length, ratingAvg: rated.length ? Math.round(rated.reduce((a, t) => a + t.rating, 0) / rated.length * 10) / 10 : 0 },
      tickets: store.list().slice(0, 1000).map(t => {
        const channel = guild?.channels.cache.get(t.channelId);
        const { transcriptKey, ...rest } = t;
        return { ...rest, exists: Boolean(channel), channelName: channel?.name || '', hasTranscript: Boolean(transcriptKey), notes: (t.notes || []).slice(-20) };
      }),
      panelTranscript: readConfig().settings.panelTranscriptDownload,
    };
  },

  // Yetkili notu panelden ekle (kullanıcı görmez; kayda ve log kanalına yazılır)
  'POST tickets/note': async (client, body) => {
    const text = String(body.text || '').trim().slice(0, 500);
    if (!text) throw new ApiError(400, 'Not boş olamaz.');
    const rec = store.get(String(body.channelId || ''));
    if (!rec) throw new ApiError(404, 'Ticket kaydı bulunamadı.');
    store.upsert(rec.channelId, { notes: [...(rec.notes || []), { by: 'Web paneli', byId: '', text, at: Date.now() }].slice(-50) });
    return { ok: true, message: 'Not eklendi.' };
  },

  // İstatistikler (kayıtlı ticketlardan hesaplanır)
  'GET stats': async () => computeStats(store.list()),

  'POST panel/publish': async client => {
    const guild = needGuild(client);
    try {
      const { channel, updated, url } = await publishPanel(guild, readConfig());
      return { ok: true, url, message: `Panel #${channel.name} kanalında ${updated ? 'güncellendi' : 'yayınlandı'}.` };
    } catch (err) { throw new ApiError(400, err.message); }
  },

  // ---- Çekilişler ----
  'GET giveaways': async () => ({ items: gw.list().slice(0, 100).map(gw.view), enabled: readConfig().giveaways.enabled }),
  'POST giveaways/start': async (client, body) => {
    const guild = needGuild(client);
    const config = readConfig();
    const channel = guild.channels.cache.get(String(body.channelId || '') || config.giveaways.channelId);
    if (!channel) throw new ApiError(400, 'Çekilişin yapılacağı kanalı seç (ya da Ayarlar\'da varsayılan kanalı belirle).');
    const ms = gw.parseDuration(body.duration);
    const res = await gw.start({ client, config, channel, hostId: /^\d{5,25}$/.test(String(body.hostId || '').trim()) ? String(body.hostId).trim() : (config.giveaways.hostId || client.user.id), ms, winners: Math.min(Math.max(parseInt(body.winners, 10) || 1, 1), 20), prize: String(body.prize || '').trim().slice(0, 200), roleId: String(body.roleId || ''), requirements: body.requirements, extra: { description: body.description, thumbnailUrl: body.thumbnailUrl ? await resolveMediaUrl(String(body.thumbnailUrl), 'Küçük görsel') : '', imageUrl: body.imageUrl ? await resolveMediaUrl(String(body.imageUrl), 'Büyük görsel') : '', pingName: body.pingName, remindMinutes: body.remindMinutes } });
    if (res.error) throw new ApiError(400, res.error);
    return { ok: true, message: 'Çekiliş başlatıldı.', url: res.url };
  },
  // Açılış mesajını panelden bir kanalda dene (örnek değişkenlerle)
  'POST openmessages/test': async (client, body) => {
    const cfg = readConfig(); const guild = getGuild(client);
    const channel = guild.channels.cache.get(String(body.channelId || ''));
    if (!channel?.isTextBased?.() || !channel.send) throw new ApiError(400, 'Önce deneme mesajının gideceği bir yazı kanalı seç.');
    let m; try { m = require('./config').cleanOpenMessages([{ ...body.message, enabled: true, delaySeconds: 0, pin: false }], 'Deneme')[0]; } catch (e) { throw new ApiError(400, e.message); }
    const button = cfg.buttons.find(b => b.id === body.buttonId) || cfg.buttons[0];
    const V = require('./variables').ticketVars(cfg, { channel, guild, user: client.user, button, number: 1, extra: { opened: '<t:' + Math.floor(Date.now() / 1000) + ':R>' } });
    const payload = require('./openMessages').buildOpenMessage(cfg, m, V, { ownerId: client.user.id, staffRoleIds: [] });
    if (!payload) throw new ApiError(400, 'Bu mesaj boş: gönderilecek yazı, embed ya da resim yok.');
    await channel.send(payload).catch(e => { throw new ApiError(400, `Gönderilemedi: ${e.message}`); });
    return { ok: true, message: `Deneme mesajı #${channel.name} kanalına gönderildi.` };
  },
  'POST giveaways/host': async (client, body) => { const r = await gw.setHost({ client, config: readConfig(), id: String(body.id || ''), hostId: body.hostId }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Düzenleyen değiştirildi, Discord mesajları güncellendi.' }; },
  'POST giveaways/detail': async (client, body) => { const d = gw.detail({ client, id: String(body.id || '') }); if (!d) throw new ApiError(404, 'Çekiliş bulunamadı.'); return d; },
  'POST giveaways/check': async (client, body) => { const r = await gw.checkUser({ client, config: readConfig(), id: String(body.id || ''), userId: String(body.userId || '').replace(/\D/g, '') }); if (r.error) throw new ApiError(400, r.error); return r; },
  'POST giveaways/override': async (client, body) => { const r = await gw.override({ client, config: readConfig(), id: String(body.id || ''), userId: String(body.userId || ''), ok: Boolean(body.ok), reason: body.reason }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: body.ok ? 'Kazanan geri alındı.' : 'Kazanan düşürüldü. Tekrar çek yapınca yerine yeni kazanan seçilir.' }; },
  // Kurulum kontrolü: çekilişin çalışması için gerekenler
  'GET giveaways/setup': async client => {
    const cfg = readConfig(); const guild = client.guilds.cache.get(getGuildId(cfg)) || client.guilds.cache.first();
    const row = (id, label, ok, detail, fix) => ({ id, label, ok, detail, fix: ok ? '' : fix });
    const rows = [];
    rows.push(row('bot', 'Bot sunucuda', Boolean(guild), guild ? guild.name : 'Bot bağlı değil', 'Botu başlat / sunucuya ekle.'));
    rows.push(row('enabled', 'Çekiliş sistemi açık', cfg.giveaways.enabled, cfg.giveaways.enabled ? 'Açık' : 'Kapalı', 'Ayarlar sekmesinden aç ve kaydet.'));
    const ch = guild?.channels.cache.get(cfg.giveaways.channelId);
    const need = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory'];
    const miss = ch ? need.filter(p => !ch.permissionsFor(guild.members.me)?.has(PermissionFlagsBits[p])) : [];
    rows.push(row('channel', 'Varsayılan çekiliş kanalı', Boolean(ch) && !miss.length, ch ? (miss.length ? `#${ch.name}: botun şu izinleri yok: ${miss.join(', ')}` : `#${ch.name}`) : 'Seçilmedi (kanal her çekilişte ayrıca seçilebilir)', 'Ayarlar sekmesinden kanal seç ve botun bu kanalda mesaj atabildiğinden emin ol.'));
    const cat = cfg.buttons.find(b => b.id === cfg.giveaways.categoryId);
    rows.push(row('category', 'Ödül talebi kategorisi', Boolean(cat), cat ? `${cat.emoji || ''} ${cat.label}` : 'Bulunamadı', 'Ayarlar sekmesinden bir kategori seç.'));
    rows.push(row('msgs', 'Mesaj sayısı şartı', true, 'Hazır (ek ayar gerekmez)', ''));
    rows.push(row('voice', 'Ses aktifliği şartı', true, 'Hazır (ek ayar gerekmez)', ''));
    rows.push(row('rolestag', 'Rol ve sunucu etiketi şartları', true, 'Hazır (ek ayar gerekmez)', ''));
    const pres = process.env.USE_PRESENCE === 'true';
    rows.push(row('presence', 'Durum şartı', pres, pres ? 'Presence Intent açık' : 'Kapalı', '.env içine USE_PRESENCE=true ekle, Developer Portal > Bot > Presence Intent\'i aç ve botu yeniden başlat.'));
    const mem = process.env.GUILD_MEMBERS_INTENT === 'true'; const mg = Boolean(guild?.members.me?.permissions.has(PermissionFlagsBits.ManageGuild));
    rows.push(row('invites', 'Davet sayısı şartı', mem && mg, `${mem ? 'Server Members Intent açık' : 'Server Members Intent kapalı'} · ${mg ? 'Sunucuyu Yönet izni var' : 'Sunucuyu Yönet izni yok'}`, 'Developer Portal > Bot > Server Members Intent\'i aç, .env içine GUILD_MEMBERS_INTENT=true ekle, bota "Sunucuyu Yönet" izni ver ve botu yeniden başlat.'));
    return { rows };
  },
  'POST giveaways/proof/add': async (client, body) => {
    const id = String(body.id || ''), type = ['text', 'link', 'image'].includes(body.type) ? body.type : 'text';
    let buffer = null;
    if (type === 'image') {
      const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(String(body.data || ''));
      if (!m) throw new ApiError(400, 'Görsel okunamadı.');
      buffer = Buffer.from(m[1], 'base64');
    }
    const r = await gw.addProof({ client, config: readConfig(), id, type, value: body.value, name: body.name, buffer });
    if (r.error) throw new ApiError(400, r.error);
    return { ok: true, message: 'Kanıt eklendi.', count: r.count };
  },
  'POST giveaways/proof/delete': async (client, body) => { const r = await gw.removeProof({ client, config: readConfig(), id: String(body.id || ''), proofId: String(body.proofId || '') }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Kanıt silindi.' }; },
  'POST giveaways/ping': async (client, body) => { const r = await gw.ping({ client, config: readConfig(), id: String(body.id || '') }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Katılmayanlar etiketlendi.' }; },
  'POST giveaways/end': async (client, body) => { const r = await gw.finish({ client, config: readConfig(), id: String(body.id || '') }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Çekiliş bitirildi.' }; },
  'POST giveaways/reroll': async (client, body) => { const r = await gw.reroll({ client, config: readConfig(), id: String(body.id || ''), count: body.count }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Tekrar çekildi.' }; },
  'POST giveaways/cancel': async (client, body) => { const r = await gw.cancel({ client, config: readConfig(), id: String(body.id || '') }); if (r.error) throw new ApiError(400, r.error); return { ok: true, message: 'Çekiliş iptal edildi.' }; },
  'POST giveaways/delete': async (client, body) => { const g = gw.get(String(body.id || '')); if (g?.status === 'running') throw new ApiError(400, 'Çalışan çekiliş silinemez; önce bitir veya iptal et.'); gw.remove(String(body.id || '')); return { ok: true, message: 'Kayıt silindi.' }; },

  'POST tickets/close': async (client, body) => {
    const channel = findTicketChannel(client, body.channelId);
    const res = await tickets.closeTicket({ channel, config: readConfig(), actor: tickets.PANEL_ACTOR, reason: String(body.reason || 'Web panelinden kapatıldı') });
    if (res.error) throw new ApiError(400, res.error);
    return { ok: true, message: 'Ticket kapatıldı.' };
  },

  'POST tickets/reopen': async (client, body) => {
    const channel = findTicketChannel(client, body.channelId);
    const res = await tickets.reopenTicket({ channel, config: readConfig(), actor: tickets.PANEL_ACTOR });
    if (res.error) throw new ApiError(400, res.error);
    return { ok: true, message: 'Ticket yeniden açıldı.' };
  },

  'POST tickets/delete': async (client, body) => {
    const channel = findTicketChannel(client, body.channelId);
    // silme gecikmeli olduğu için beklemeden cevap veriyoruz
    tickets.deleteTicket({ channel, config: readConfig(), actor: tickets.PANEL_ACTOR, reason: 'Web panelinden silindi' })
      .catch(err => console.error('[PANEL] ticket silinemedi:', err.message));
    return { ok: true, message: 'Ticket siliniyor; transcript log kanalına gönderilecek.' };
  },
};

module.exports = { ApiError, handlers, publicStats, computeStats };
