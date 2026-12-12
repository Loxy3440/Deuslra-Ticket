const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { readConfig } = require('../utils/config');

module.exports = {
  data: new SlashCommandBuilder().setName('dmplan').setDescription('Planlanmış / giden DM işlerini göster ve iptal et')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).setDMPermission(false),
  async execute(interaction) { await require('../utils/dm').cmdPlan(interaction, readConfig()); },
};
