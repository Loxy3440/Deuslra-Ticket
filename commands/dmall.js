const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { readConfig } = require('../utils/config');

module.exports = {
  data: new SlashCommandBuilder().setName('dmall').setDescription('Herkese (ya da bir role) sade DM at (mesaj ve/veya dosya)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).setDMPermission(false)
    .addStringOption(o => o.setName('mesaj').setDescription('Mesaj (alt satır için \\n yaz; {isim} kişinin adı olur)').setMaxLength(2000).setRequired(false))
    .addAttachmentOption(o => o.setName('dosya').setDescription('Dosya (en fazla 8 MB)').setRequired(false))
    .addStringOption(o => o.setName('zaman').setDescription('Ne zaman: 30m, 2h, 1d ya da 21:30 (Türkiye saati). Boşsa onaydan sonra hemen').setRequired(false))
    .addRoleOption(o => o.setName('rol').setDescription('Sadece bu roldekilere (boşsa herkese)').setRequired(false)),
  async execute(interaction) { await require('../utils/dm').cmdDmAll(interaction, readConfig()); },
};
