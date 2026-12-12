const { ActivityType, Events, REST, Routes } = require('discord.js');
const { readConfig, getGuildId } = require('../utils/config');
const { startInactivityWatcher } = require('../utils/inactivity');
const { setClient } = require('../utils/variables');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    try {
      const guildId = getGuildId(readConfig()) || client.guilds.cache.first()?.id;
      if (!guildId) throw new Error('Sunucu bulunamadı. .env içine DISCORD_GUILD_ID yaz veya botu bir sunucuya ekle.');
      const body = [...client.commands.values()].map(c => c.data.toJSON());
      await new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN)
        .put(Routes.applicationGuildCommands(client.user.id, guildId), { body });
      console.info(`[BOT] ${client.user.tag} hazır · ${body.length} komut kaydedildi · kopya: ${process.env.RENDER_INSTANCE_ID || require('os').hostname()} (pid ${process.pid})`);
    } catch (err) {
      console.error('[BOT] Komutlar kaydedilemedi:', err.message);
    }
    setClient(client);
    startInactivityWatcher(client);
    require('../utils/giveaways').startGiveawayWatcher(client);
    require('../utils/dm').startWatcher(client);
    client.user.setPresence({ status: 'online', activities: [{ name: 'destek talepleri', type: ActivityType.Watching }] });
  },
};
