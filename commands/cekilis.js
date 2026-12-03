const { SlashCommandBuilder } = require('discord.js');
const { readConfig } = require('../utils/config');
const gw = require('../utils/giveaways');

const idOpt = o => o.setName('id').setDescription('Çekiliş ID (boşsa en son)').setRequired(false);
module.exports = {
  data: new SlashCommandBuilder().setName('cekilis').setDescription('Çekiliş yönetimi (yetkililer)')
    .addSubcommand(s => s.setName('baslat').setDescription('Bu kanalda çekiliş başlat')
      .addStringOption(o => o.setName('sure').setDescription('Örn: 30m, 2h, 1d, 1h30m').setRequired(true))
      .addIntegerOption(o => o.setName('kazanan').setDescription('Kazanan sayısı').setMinValue(1).setMaxValue(20).setRequired(true))
      .addStringOption(o => o.setName('odul').setDescription('Ödül').setMaxLength(200).setRequired(true))
      .addIntegerOption(o => o.setName('invite').setDescription('Şart: en az davet sayısı').setMinValue(1))
      .addIntegerOption(o => o.setName('mesaj').setDescription('Şart: en az mesaj sayısı').setMinValue(1))
      .addIntegerOption(o => o.setName('ses').setDescription('Şart: seste en az dakika').setMinValue(1))
      .addRoleOption(o => o.setName('rol').setDescription('Şart: bu role sahip olmalı'))
      .addStringOption(o => o.setName('tag').setDescription('Şart: isimde bu yazı olmalı').setMaxLength(40))
      .addStringOption(o => o.setName('aciklama').setDescription('Embed açıklaması (yazarsan görünür)').setMaxLength(1500))
      .addStringOption(o => o.setName('bildirim').setDescription('Herkese verilip katılandan alınan etiket rolünün adı').setMaxLength(100))
      .addIntegerOption(o => o.setName('hatirlat').setDescription('Bitmeye kaç dk kala katılmayanlar etiketlensin').setMinValue(1))
      .addStringOption(o => o.setName('kucuk').setDescription('Küçük görsel (thumbnail) adresi'))
      .addStringOption(o => o.setName('buyuk').setDescription('Büyük görsel adresi'))
      .addStringOption(o => o.setName('durum').setDescription('Şart: özel durumda bu yazı olmalı').setMaxLength(60)))
    .addSubcommand(s => s.setName('etiketle').setDescription('Katılmayanları etiketle').addStringOption(idOpt))
    .addSubcommand(s => s.setName('bitir').setDescription('Çekilişi şimdi bitir').addStringOption(idOpt))
    .addSubcommand(s => s.setName('tekrar').setDescription('Tekrar çek').addStringOption(idOpt).addIntegerOption(o => o.setName('adet').setDescription('Kaç yeni kazanan').setMinValue(1).setMaxValue(20)))
    .addSubcommand(s => s.setName('iptal').setDescription('Çekilişi iptal et').addStringOption(idOpt))
    .addSubcommand(s => s.setName('liste').setDescription('Çalışan çekilişler')),
  async execute(interaction) {
    const config = readConfig();
    await interaction.deferReply({ ephemeral: true });
    const sub = interaction.options.getSubcommand();
    const id = interaction.options.getString('id') || '';
    const rest = sub === 'baslat'
      ? `${interaction.options.getString('sure')} ${interaction.options.getInteger('kazanan')} ${interaction.options.getString('odul')}${['invite', 'mesaj', 'ses'].map(k => (interaction.options.getInteger(k) ? ` --${k} ${interaction.options.getInteger(k)}` : '')).join('')}${interaction.options.getRole('rol') ? ` --rol ${interaction.options.getRole('rol').id}` : ''}${interaction.options.getString('tag') ? ` --tag ${interaction.options.getString('tag')}` : ''}${interaction.options.getString('durum') ? ` --durum ${interaction.options.getString('durum')}` : ''}${[['aciklama', 'aciklama'], ['bildirim', 'bildirim'], ['kucuk', 'kucuk'], ['buyuk', 'resim']].map(([o, f]) => (interaction.options.getString(o) ? ` --${f} ${interaction.options.getString(o)}` : '')).join('')}${interaction.options.getInteger('hatirlat') ? ` --hatirlat ${interaction.options.getInteger('hatirlat')}` : ''}`
      : `${id} ${interaction.options.getInteger('adet') || ''}`;
    const action = { baslat: 'gstart', bitir: 'gend', tekrar: 'greroll', iptal: 'gcancel', liste: 'glist', etiketle: 'gping' }[sub];
    const r = await gw.runCommand({ action, config, client: interaction.client, channel: interaction.channel, member: interaction.member, user: interaction.user, rest });
    await interaction.editReply({ content: r.text || '✅', allowedMentions: { parse: [] } });
  },
};
