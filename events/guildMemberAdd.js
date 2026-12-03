const { Events } = require('discord.js');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) {
    try { await require('../utils/giveaways').memberJoined(member); } catch { /* bildirim rolü hatası bot akışını etkilemesin */ }
  },
};
