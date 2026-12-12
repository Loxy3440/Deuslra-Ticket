const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { readConfig } = require('../utils/config');

module.exports = {
  data: new SlashCommandBuilder().setName('dm').setDescription('Bir kişiye sade DM at (mesaj ve/veya dosya)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).setDMPermission(false)
    .addUserOption(o => o.setName('kullanici').setDescription('Kime').setRequired(true))
    .addStringOption(o => o.setName('mesaj').setDescription('Mesaj (alt satır için \\n yaz; {isim} kişinin adı olur)').setMaxLength(2000).setRequired(false))
    .addAttachmentOption(o => o.setName('dosya').setDescription('Dosya (en fazla 8 MB)').setRequired(false))
    .addStringOption(o => o.setName('zaman').setDescription('Ne zaman: 30m, 2h, 1d ya da 21:30 (Türkiye saati). Boşsa hemen').setRequired(false)),
  async execute(interaction) { await require('../utils/dm').cmdDm(interaction, readConfig()); },
};
