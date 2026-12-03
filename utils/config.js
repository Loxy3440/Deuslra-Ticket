const path = require('path');
const { readJson } = require('./json');
const db = require('./db');
const { MESSAGE_DEFS, SITE_DEFS, normalizeTexts } = require('./messages');
const { ACTIONS, PERMISSIONS, DEFAULT_COMMANDS } = require('./commandDefs');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'ticket-config.json');
const EXAMPLE_PATH = path.join(ROOT, 'config', 'ticket-config.example.json');
const DATA_DIR = path.join(ROOT, 'data');
const PANEL_STATE_PATH = path.join(DATA_DIR, 'panel-message.json');

class ConfigError extends Error {}

const BUTTON_COLORS = ['primary', 'secondary', 'success', 'danger'];
const PANEL_STYLES = ['buttons', 'dropdown', 'both'];

function defaultConfig() {
  return {
    version: 1,
    brandName: 'Deuslra Destek',
    guildId: '',
    panel: {
      channelId: '',
      style: 'buttons',
      placeholder: 'Bir kategori seç…',
      title: 'Nasıl yardımcı olabiliriz?',
      content: '',
      description: 'Destek talebin ekibimize özel bir kanalda oluşturulur. En kısa sürede dönüş yapacağız.',
      footer: 'Deuslra Destek',
      color: '#8B5CF6',
      imageUrl: '',
      thumbnailUrl: '',
    },
    ticketCategoryId: '',
    logChannelId: '',
    supportRoleIds: [],
    buttons: [
      {
        id: 'genel-destek', label: 'Genel destek', emoji: '✉️', color: 'primary', categoryId: '', roleIds: [], maxOpen: 0, faq: { enabled: false, title: '', text: '' }, formEnabled: true,
        formFields: [{ label: 'Konu', placeholder: 'Sana nasıl yardımcı olabiliriz?', required: true }],
      },
    ],
    colors: { main: '#8B5CF6', success: '#22C55E', warning: '#F59E0B', danger: '#EF4444' },
    messages: {},
    site: {},
    ticketButtons: [],
    canned: [],
    commands: { enabled: true, prefix: '.', deleteInvocation: false, replyDeleteSeconds: 0, list: DEFAULT_COMMANDS },
    ticketEmbed: { title: 'Ticket #{number} · {category}', color: '#8B5CF6', footer: '', imageUrl: '', thumbnailUrl: '', showDetails: true,
      tipsEnabled: true, tipsTitle: '💡 İpuçları',
      tips: [
        'Yetkiliyi çağırmak için **{btn_callstaff}** butonuna bas.',
        'Yazıyla da yapabilirsin: `{prefix}{cmd_callstaff}` yetkiliyi çağırır, `{prefix}{cmd_close}` talebi kapatır.',
        'İşin bittiğinde **{btn_close}** butonuyla talebi kapatabilirsin.',
        'Sorununu ayrıntılı yaz, varsa ekran görüntüsü ekle; ekibimiz en kısa sürede dönecek.',
      ] },
    actions: {
      close: { label: 'Talebi kapat', emoji: '🔒', color: 'danger', cooldownSeconds: 0 },
      claim: { label: 'Üzerime al', emoji: '🙋', color: 'success', cooldownSeconds: 0 },
      callStaff: { label: 'Ekibi çağır', emoji: '📣', color: 'secondary', cooldownSeconds: 0 },
    },
    settings: {
      maxOpenPerUser: 1,
      ticketsEnabled: true,
      panelTranscriptDownload: true,
      hours: { enabled: false, days: [0, 1, 2, 3, 4, 5, 6].map(() => ({ on: true, start: '10:00', end: '22:00' })) },
      blockedUsers: [],
      ratingEnabled: true,
      inactivityEnabled: false,
      inactivityWarnHours: 24,
      inactivityCloseHours: 24,
      deleteDelaySeconds: 5,
      pingSupportOnOpen: true,
      transcript: true,
      dmOnClose: true,
      dmTranscript: true,
      transcriptAdminIds: ['1400335230220505089'],
      askCloseReason: 'staff',
      closeReasonRequired: true,
      channelNameFormat: 'ticket-{number}-{user}',
      closedPrefix: 'closed-',
      welcomeMessage: '{user} hoş geldin! Destek ekibi kısa süre içinde burada olacak. Sorununu ayrıntılı yazabilirsin.',
    },
  };
}

const str = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const cleanId = v => { const s = String(v ?? '').trim(); return /^\d{15,25}$/.test(s) ? s : ''; };
const cleanColor = v => (/^#[0-9a-f]{6}$/i.test(String(v ?? '').trim()) ? String(v).trim() : '#8B5CF6');
// Görsel adresi: boşsa boş kalır; doluysa geçerli bir http(s) adresi olmalı. Sessizce silmek yerine hata verir ki kullanıcı fark etsin.
const cleanUrl = (v, label = 'Görsel') => {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!/^https?:\/\/\S{1,2000}$/i.test(s)) throw new ConfigError(`${label} adresi geçersiz: http:// veya https:// ile başlamalı, boşluk içermemeli ve 2000 karakteri geçmemeli.`);
  return s;
};
// Ticket açılış mesajları: embed / line (çizgi resmi) / yazı; en fazla 10 tane
const OPEN_TYPES = ['embed', 'line', 'text'];
const cleanOpenMessages = (list, label) => (Array.isArray(list) ? list : []).slice(0, 10).map((m, i) => {
  const e = m?.embed && typeof m.embed === 'object' ? m.embed : {};
  const fields = (Array.isArray(e.fields) ? e.fields : []).slice(0, 10).map(f => ({ name: str(f?.name, 256), value: str(f?.value, 1024), inline: bool(f?.inline, false) })).filter(f => f.name || f.value);
  const where = `${label} ${i + 1}. açılış mesajı`;
  return {
    id: str(m?.id, 40) || `m${i + 1}`,
    enabled: bool(m?.enabled, true),
    name: str(m?.name, 60),
    type: OPEN_TYPES.includes(m?.type) ? m.type : 'embed',
    content: str(m?.content, 2000),
    lineUrl: str(m?.lineUrl, 2000) && (/\{\w+\}/.test(str(m?.lineUrl, 2000)) ? str(m?.lineUrl, 2000) : cleanUrl(m?.lineUrl, `${where} · çizgi resmi`)),
    lineMode: m?.lineMode === 'embed' ? 'embed' : 'plain',
    embed: {
      title: str(e.title, 256), description: str(e.description, 4000), color: cleanColorOr(e.color, ''),
      authorName: str(e.authorName, 256), authorIcon: cleanUrl(e.authorIcon, `${where} · üst yazı ikonu`),
      thumbnailUrl: str(e.thumbnailUrl, 2000) && (/\{\w+\}/.test(str(e.thumbnailUrl, 2000)) ? str(e.thumbnailUrl, 2000) : cleanUrl(e.thumbnailUrl, `${where} · küçük resim`)),
      imageUrl: str(e.imageUrl, 2000) && (/\{\w+\}/.test(str(e.imageUrl, 2000)) ? str(e.imageUrl, 2000) : cleanUrl(e.imageUrl, `${where} · büyük resim`)),
      footer: str(e.footer, 2048), timestamp: bool(e.timestamp, false), fields,
    },
    buttons: (Array.isArray(m?.buttons) ? m.buttons : []).slice(0, 5).map(b => ({ label: str(b?.label, 80), emoji: str(b?.emoji, 64), url: cleanUrl(b?.url, `${where} · buton linki`) })).filter(b => b.url && (b.label || b.emoji)),
    pingOwner: bool(m?.pingOwner, false), pingStaff: bool(m?.pingStaff, false), pin: bool(m?.pin, false),
    delaySeconds: clampInt(m?.delaySeconds, 0, 60, 0),
  };
});
const cleanColorOr = (v, def) => (/^#[0-9a-f]{6}$/i.test(String(v ?? '').trim()) ? String(v).trim() : def);
// Kanal adı kalıbı: küçük harf/rakam/-/_ ve {number} {user}; {number} zorunlu
const cleanChannelFormat = v => {
  const s = String(v ?? '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_{}-]/g, '').slice(0, 60);
  return s.includes('{number}') ? s : '';
};
// Çalışma saatleri: 7 gün (Pzt..Paz), her gün açık/kapalı + başlangıç/bitiş (SS:DD)
function normalizeHours(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => {
    const d = raw.days?.[i] || {};
    const time = (v, fb) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : fb);
    return { on: bool(d.on, true), start: time(d.start, '10:00'), end: time(d.end, '22:00') };
  });
  return { enabled: bool(raw.enabled, false), days };
}

// Hazır cevaplar: .cevap <ad> ile (veya bir butonla) kanala gönderilen yazılar
function normalizeCanned(input) {
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > 50) throw new ConfigError('En fazla 50 hazır cevap olabilir.');
  const used = new Set();
  return raw.map((c, i) => {
    const text = str(c?.text, 1800);
    const name = slug(c?.name) .slice(0, 30);
    if (!name) throw new ConfigError(`${i + 1}. hazır cevabın adı boş olamaz.`);
    if (!text) throw new ConfigError(`"${name}" hazır cevabının metni boş.`);
    if (used.has(name)) throw new ConfigError(`"${name}" adı iki hazır cevapta kullanılmış.`);
    used.add(name);
    return { name, text };
  });
}

// Kara liste: talep açamayan kullanıcılar
function normalizeBlocked(input) {
  const seen = new Set();
  const out = [];
  for (const b of (Array.isArray(input) ? input : [])) {
    const id = cleanId(typeof b === 'string' ? b : b?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, reason: typeof b === 'object' ? str(b?.reason, 200) : '', tag: typeof b === 'object' ? str(b?.tag, 60) : '' });
  }
  return out.slice(0, 300);
}

// Kayıtlı ayar okunurken (lenient) bozuk tek bir buton/komut bütün ayarı çöpe atmasın diye atlanır; panelden kaydederken ise hata verilir.
let LENIENT = false;

// Ticket kanalındaki ek butonlar: her biri bir eyleme bağlanır (kişi ekle, kapat, özel cevap...)
function normalizeTicketButtons(input) {
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > 20) throw new ConfigError('En fazla 20 ek buton olabilir.');
  const used = new Set();
  return raw.flatMap((b, i) => {
    const action = ACTIONS[b?.action] ? b.action : 'reply';
    const label = str(b?.label, 80);
    if (!label) throw new ConfigError(`${i + 1}. ek butonun adı boş olamaz.`);
    let id = slug(b?.id || label).slice(0, 30) || `buton-${i + 1}`;
    while (used.has(id)) id = `${id.slice(0, 26)}-${i + 1}`;
    used.add(id);
    const response = str(b?.response, 1500);
    if (action === 'reply' && !response) {
      if (LENIENT) { console.warn(`[CONFIG] "${label}" butonu atlandı (özel cevap boş ya da eylem tanınmıyor).`); return []; }
      throw new ConfigError(`"${label}" butonu "Özel cevap" olarak ayarlı ama cevap metni boş.`);
    }
    return [{
      id, label, emoji: str(b?.emoji, 64),
      color: BUTTON_COLORS.includes(b?.color) ? b.color : 'secondary',
      action,
      where: ['open', 'closed', 'both'].includes(b?.where) ? b.where : 'open',
      enabled: bool(b?.enabled, true),
      permission: PERMISSIONS[b?.permission] ? b.permission : ACTIONS[action].perm,
      roleIds: [...new Set((Array.isArray(b?.roleIds) ? b.roleIds : []).map(cleanId).filter(Boolean))].slice(0, 10),
      cooldownSeconds: clampInt(b?.cooldownSeconds, 0, 86400, 0),
      response,
    }];
  });
}

// Yazıyla komutlar (.close vb.): adlar benzersiz olmalı, eylem listede olmalı
const cleanCmdName = (v, prefix) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, '').slice(prefix.length && String(v ?? '').trim().startsWith(prefix) ? prefix.length : 0, 40);
function normalizeCommands(input, d) {
  const k = input && typeof input === 'object' ? input : {};
  const rawPrefix = typeof k.prefix === 'string' ? k.prefix.trim() : '';
  if (rawPrefix && !/^\S{1,3}$/.test(rawPrefix)) throw new ConfigError('Komut öneki 1-3 karakter olmalı ve boşluk içermemeli (örn. . ! ?).');
  const prefix = rawPrefix || d.prefix;
  const seen = new Map();
  const nameRe = /^[a-z0-9çğıöşü_-]{1,20}$/;
  const checkName = (n, label) => {
    if (LENIENT && (!nameRe.test(n) || seen.has(n))) { console.warn(`[CONFIG] "${n}" adı geçersiz ya da çift, atlandı.`); return null; }
    if (!nameRe.test(n)) throw new ConfigError(`Komut adı geçersiz: "${n}" (${label}). Küçük harf, rakam, - ve _ kullan, en fazla 20 karakter.`);
    if (seen.has(n)) throw new ConfigError(`"${n}" adı iki yerde kullanılmış. Her komut ve ek ad benzersiz olmalı.`);
    seen.set(n, true);
    return n;
  };
  const rawList = Array.isArray(k.list) ? k.list : d.list;
  if (rawList.length > 40) throw new ConfigError('En fazla 40 komut olabilir.');
  let list = rawList.map((cmd, i) => {
    const action = ACTIONS[cmd?.action] ? cmd.action : 'reply';
    const name = checkName(cleanCmdName(cmd?.name, prefix), `${i + 1}. komut`);
    if (name === null) return null;
    const aliases = (Array.isArray(cmd?.aliases) ? cmd.aliases : String(cmd?.aliases ?? '').split(/[\s,]+/))
      .map(a => cleanCmdName(a, prefix)).filter(Boolean).slice(0, 5).map(a => checkName(a, `${name} için ek ad`)).filter(Boolean);
    return {
      id: slug(cmd?.id || name) || `komut-${i + 1}`,
      name, aliases, action,
      enabled: bool(cmd?.enabled, true),
      permission: PERMISSIONS[cmd?.permission] ? cmd.permission : ACTIONS[action].perm,
      roleIds: [...new Set((Array.isArray(cmd?.roleIds) ? cmd.roleIds : []).map(cleanId).filter(Boolean))].slice(0, 10),
      ticketOnly: bool(cmd?.ticketOnly, ACTIONS[action].needsTicket),
      cooldownSeconds: clampInt(cmd?.cooldownSeconds, 0, 3600, 0),
      description: str(cmd?.description, 120),
      response: str(cmd?.response, 1500),
    };
  });
  list = list.filter(Boolean);
  if (LENIENT) list = list.filter(c => { const ok = !(c.action === 'reply' && !c.response); if (!ok) console.warn(`[CONFIG] "${c.name}" komutu atlandı (özel cevap boş ya da eylem tanınmıyor).`); return ok; });
  if (list.some(c => c.action === 'reply' && !c.response)) {
    const bad = list.find(c => c.action === 'reply' && !c.response);
    throw new ConfigError(`"${bad.name}" komutu "Özel cevap" olarak ayarlı ama cevap metni boş.`);
  }
  return {
    enabled: bool(k.enabled, d.enabled),
    prefix,
    deleteInvocation: bool(k.deleteInvocation, d.deleteInvocation),
    replyDeleteSeconds: clampInt(k.replyDeleteSeconds, 0, 300, d.replyDeleteSeconds),
    list,
  };
}
const clampInt = (v, min, max, def) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

function slug(text) {
  return String(text || '').toLowerCase()
    .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

// Panelden veya dosyadan gelen her şeyi temizler ve doğrular. Hatalıysa ConfigError fırlatır.
function normalizeConfig(input) {
  const d = defaultConfig();
  const c = input && typeof input === 'object' ? input : {};
  const p = c.panel && typeof c.panel === 'object' ? c.panel : {};
  const s = c.settings && typeof c.settings === 'object' ? c.settings : {};
  const a = c.actions && typeof c.actions === 'object' ? c.actions : {};
  const te = c.ticketEmbed && typeof c.ticketEmbed === 'object' ? c.ticketEmbed : {};

  const action = key => ({
    label: str(a[key]?.label, 80) || d.actions[key].label,
    emoji: str(a[key]?.emoji ?? d.actions[key].emoji, 64),
    color: BUTTON_COLORS.includes(a[key]?.color) ? a[key].color : d.actions[key].color,
    cooldownSeconds: clampInt(a[key]?.cooldownSeconds, 0, 86400, 0),
  });

  const g = c.giveaways && typeof c.giveaways === 'object' ? c.giveaways : {};
  const gs = g.site && typeof g.site === 'object' ? g.site : {};
  const used = new Set();
  const rawButtons = Array.isArray(c.buttons) ? [...c.buttons] : [];
  // Çekiliş sistemi açıksa ödül talepleri için gizli bir "Çekiliş Ödülü" ticket kategorisi hazır bulunur
  const gwEnabled = bool(g.enabled, true);
  let gwCategoryId = slug(g.categoryId) || 'cekilis-odul';
  if (gwEnabled && rawButtons.length && !rawButtons.some(b => slug(b?.id) === gwCategoryId)) {
    rawButtons.push({ id: gwCategoryId, label: 'Çekiliş Ödülü', emoji: '🎁', color: 'success', description: 'Çekiliş ödülünü teslim alma talebi', hidden: true });
  }
  if (!rawButtons.length) throw new ConfigError('En az bir ticket butonu eklemelisin.');
  if (rawButtons.length > 25) throw new ConfigError('Bir panelde en fazla 25 buton olabilir.');
  const buttons = rawButtons.map((b, i) => {
    const label = str(b?.label, 80);
    if (!label) throw new ConfigError(`${i + 1}. butonun adı boş olamaz.`);
    let id = slug(b?.id) || slug(label) || `buton-${i + 1}`;
    for (let n = 2; used.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    used.add(id);
    const rawFields = Array.isArray(b?.formFields) ? b.formFields : [];
    if (rawFields.length > 5) throw new ConfigError(`"${label}" butonunda en fazla 5 form alanı olabilir.`);
    const formFields = rawFields.map((f, j) => {
      const fl = str(f?.label, 45);
      if (!fl) throw new ConfigError(`"${label}" butonunun ${j + 1}. form alanının adı boş.`);
      return { label: fl, placeholder: str(f?.placeholder, 100), required: bool(f?.required, true) };
    });
    return {
      id, label,
      description: str(b?.description, 100),
      emoji: str(b?.emoji, 64),
      color: BUTTON_COLORS.includes(b?.color) ? b.color : 'primary',
      categoryId: cleanId(b?.categoryId),
      cooldownSeconds: clampInt(b?.cooldownSeconds, 0, 604800, 0),
      formEnabled: bool(b?.formEnabled, false) && formFields.length > 0,
      formFields,
      roleIds: [...new Set((Array.isArray(b?.roleIds) ? b.roleIds : []).map(cleanId).filter(Boolean))].slice(0, 10),
      maxOpen: clampInt(b?.maxOpen, 0, 10, 0),
      hidden: bool(b?.hidden, false),
      faq: { enabled: bool(b?.faq?.enabled, false) && Boolean(str(b?.faq?.text, 1500)), title: str(b?.faq?.title, 100), text: str(b?.faq?.text, 1500) },
      openMessages: cleanOpenMessages(b?.openMessages, `"${label}" kategorisinin`),
    };
  });

  const style = PANEL_STYLES.includes(p.style) ? p.style : 'buttons';
  // Discord bir mesajda en fazla 5 satır izin verir: açılır liste 1 satır tuttuğu için butonlara 4 satır (20 buton) kalır.
  if (style === 'both' && buttons.length > 20) throw new ConfigError('Buton + açılır liste modunda en fazla 20 kategori olabilir. Menü türünü "Açılır liste" yap veya kategori sayısını azalt.');

  return {
    version: 1,
    openMessages: cleanOpenMessages(c.openMessages, 'Genel'),
    giveaways: {
      enabled: gwEnabled,
      channelId: cleanId(g.channelId),
      categoryId: gwCategoryId,
      claimHours: clampInt(g.claimHours, 0, 720, 72),
      showOnSite: bool(g.showOnSite, true),
      showWinnersOnSite: bool(g.showWinnersOnSite, true),
      hostId: cleanId(g.hostId), // varsayılan düzenleyen (kullanıcı ID); boşsa çekilişi başlatan kişi / bot
      site: { // sitedeki çekiliş bölümü seçenekleri
        host: bool(gs.host, true), requirements: bool(gs.requirements, true), entries: bool(gs.entries, true), channel: bool(gs.channel, true),
        countdown: bool(gs.countdown, true), filters: bool(gs.filters, true), howTo: bool(gs.howTo, true), showCancelled: bool(gs.showCancelled, false),
        maxRunning: clampInt(gs.maxRunning, 1, 30, 10), maxEnded: clampInt(gs.maxEnded, 1, 50, 8), layout: ['cards', 'list'].includes(gs.layout) ? gs.layout : 'cards',
      },
    },
    brandName: str(c.brandName, 40) || d.brandName,
    guildId: cleanId(c.guildId),
    panel: {
      channelId: cleanId(p.channelId),
      style,
      placeholder: str(p.placeholder, 100) || d.panel.placeholder,
      title: str(p.title, 256),
      content: str(p.content, 2000),
      description: str(p.description, 4000),
      footer: str(p.footer, 200),
      color: cleanColor(p.color),
      imageUrl: cleanUrl(p.imageUrl, 'Büyük görsel'),
      thumbnailUrl: cleanUrl(p.thumbnailUrl, 'Küçük görsel'),
    },
    ticketCategoryId: cleanId(c.ticketCategoryId),
    logChannelId: cleanId(c.logChannelId),
    supportRoleIds: [...new Set((Array.isArray(c.supportRoleIds) ? c.supportRoleIds : []).map(cleanId).filter(Boolean))].slice(0, 10),
    buttons,
    ticketEmbed: {
      title: str(te.title, 256) || d.ticketEmbed.title,
      color: cleanColor(te.color ?? d.ticketEmbed.color),
      footer: str(te.footer, 200),
      imageUrl: cleanUrl(te.imageUrl, 'Talep içi büyük görsel'),
      thumbnailUrl: cleanUrl(te.thumbnailUrl, 'Talep içi küçük görsel'),
      showDetails: bool(te.showDetails, true),
      tipsEnabled: bool(te.tipsEnabled, d.ticketEmbed.tipsEnabled),
      tipsTitle: str(te.tipsTitle, 100) || d.ticketEmbed.tipsTitle,
      tips: Array.isArray(te.tips) ? te.tips.map(x => str(x, 300)).filter(Boolean).slice(0, 10) : d.ticketEmbed.tips,
    },
    colors: Object.fromEntries(['main', 'success', 'warning', 'danger'].map(k => [k, cleanColorOr(c.colors?.[k], d.colors[k])])),
    commands: normalizeCommands(c.commands, d.commands),
    ticketButtons: normalizeTicketButtons(c.ticketButtons),
    canned: normalizeCanned(c.canned),
    messages: normalizeTexts(c.messages, MESSAGE_DEFS),
    site: normalizeTexts(c.site, SITE_DEFS),
    actions: { close: action('close'), claim: action('claim'), callStaff: action('callStaff') },
    settings: {
      maxOpenPerUser: clampInt(s.maxOpenPerUser, 1, 5, d.settings.maxOpenPerUser),
      ticketsEnabled: bool(s.ticketsEnabled, d.settings.ticketsEnabled),
      panelTranscriptDownload: bool(s.panelTranscriptDownload, d.settings.panelTranscriptDownload),
      hours: normalizeHours(s.hours),
      blockedUsers: normalizeBlocked(s.blockedUsers),
      ratingEnabled: bool(s.ratingEnabled, d.settings.ratingEnabled),
      inactivityEnabled: bool(s.inactivityEnabled, d.settings.inactivityEnabled),
      inactivityWarnHours: clampInt(s.inactivityWarnHours, 1, 720, d.settings.inactivityWarnHours),
      inactivityCloseHours: clampInt(s.inactivityCloseHours, 1, 720, d.settings.inactivityCloseHours),
      deleteDelaySeconds: clampInt(s.deleteDelaySeconds, 0, 60, d.settings.deleteDelaySeconds),
      pingSupportOnOpen: bool(s.pingSupportOnOpen, d.settings.pingSupportOnOpen),
      transcript: bool(s.transcript, d.settings.transcript),
      dmOnClose: bool(s.dmOnClose, d.settings.dmOnClose),
      dmTranscript: bool(s.dmTranscript, d.settings.dmTranscript),
      // Ticket sahibi dışında transcript indirebilen kullanıcılar (destek ekibi bile indiremez)
      transcriptAdminIds: Array.isArray(s.transcriptAdminIds) ? [...new Set(s.transcriptAdminIds.map(cleanId).filter(Boolean))].slice(0, 10) : d.settings.transcriptAdminIds,
      // Kapatırken sebep kime sorulsun: staff = sadece destek ekibine, everyone = herkese, nobody = kimseye
      askCloseReason: ['staff', 'everyone', 'nobody'].includes(s.askCloseReason) ? s.askCloseReason : d.settings.askCloseReason,
      closeReasonRequired: bool(s.closeReasonRequired, d.settings.closeReasonRequired),
      channelNameFormat: cleanChannelFormat(s.channelNameFormat) || d.settings.channelNameFormat,
      closedPrefix: typeof s.closedPrefix === 'string' ? s.closedPrefix.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) : d.settings.closedPrefix,
      welcomeMessage: str(s.welcomeMessage, 500) || d.settings.welcomeMessage,
    },
  };
}

function readConfig() {
  let raw = db.get('config');
  if (!raw) raw = readJson(EXAMPLE_PATH) || defaultConfig();
  LENIENT = true;
  try { return normalizeConfig(raw); }
  catch (err) {
    console.error('[CONFIG] Ayar dosyası hatalı, varsayılan kullanılıyor:', err.message);
    try { return normalizeConfig(defaultConfig()); } catch { return defaultConfig(); } // varsayılan da normalize edilsin (eksik bölüm kalmasın)
  } finally { LENIENT = false; }
}

function writeConfig(input) {
  const clean = normalizeConfig(input);
  const prev = db.get('config', null);
  if (prev && JSON.stringify(prev) !== JSON.stringify(clean)) db.set('config-backup', { savedAt: Date.now(), config: prev }); // üzerine yazılmadan önceki ayar saklanır
  db.set('config', clean);
  return clean;
}

function getGuildId(config) {
  return process.env.DISCORD_GUILD_ID || config.guildId || '';
}

// ---- ticket kanalı konusu (topic): ticket bilgisi kanalın kendisinde saklanır ----
function buildTicketTopic({ ownerId, buttonId, status = 'open', claimId = null, number = 0 }) {
  return [
    `ticket-owner:${ownerId}`,
    `ticket-button:${buttonId}`,
    `ticket-no:${number}`,
    `ticket-status:${status}`,
    ...(claimId ? [`ticket-claim:${claimId}`] : []),
  ].join(' | ');
}

function parseTicket(channel) {
  const topic = channel?.topic;
  if (!topic || !topic.includes('ticket-owner:')) return null;
  const get = re => topic.match(re)?.[1]?.trim() ?? null;
  return {
    ownerId: get(/ticket-owner:(\d+)/),
    buttonId: get(/ticket-button:([^|]+)/),
    number: Number(get(/ticket-no:(\d+)/) || 0),
    status: get(/ticket-status:(open|closed)/) || 'open',
    claimId: get(/ticket-claim:(\d+)/),
  };
}

function readPanelState() { return db.get('panel-message'); }
function writePanelState(state) { db.set('panel-message', state); }

module.exports = {
  ConfigError, PANEL_STYLES, ROOT, DATA_DIR, CONFIG_PATH, defaultConfig, normalizeConfig,
  readConfig, writeConfig, getGuildId, buildTicketTopic, parseTicket, readPanelState, writePanelState, slug, cleanOpenMessages };
