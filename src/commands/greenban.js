// /greenban <user> [reason] — v2.5.0. greenbot ignores the user completely from now on and every pool image
// they contributed is deleted and hash-blocked. Admins (OWNER_ID / ADMIN_IDS) only.
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { isAdmin } from '../shared/constants.js';
import { greenban, canBeBanned, isBanned } from '../features/moderation/ban.js';

export const data = new SlashCommandBuilder()
  .setName('greenban')
  .setDescription('Make greenbot completely ignore a user (and purge their images from his pool).')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .addUserOption(o => o.setName('user').setDescription('Who to ban').setRequired(true))
  .addStringOption(o => o.setName('reason').setDescription('Why (kept in the ban list)').setMaxLength(200));

export async function execute(interaction) {
  if (!isAdmin(interaction.user.id)) return interaction.reply({ content: 'no.', flags: 64 });
  const user = interaction.options.getUser('user', true);
  const reason = interaction.options.getString('reason') ?? null;

  if (!canBeBanned(user.id, interaction.client.user.id)) {
    return interaction.reply({ content: `can't greenban ${user} — admins, the owner and the bot are protected.`, flags: 64, allowedMentions: { parse: [] } });
  }
  const already = isBanned(user.id);
  await interaction.deferReply({ flags: 64 });
  const { purged } = await greenban(user.id, { by: interaction.user.id, reason });
  await interaction.editReply({
    content: `${already ? 'updated' : 'greenbanned'} ${user} (\`${user.id}\`)${reason ? ` — ${reason}` : ''}. ` +
      `he ignores them completely now.${purged ? ` purged ${purged} of their image(s) from the pool.` : ''}`,
    allowedMentions: { parse: [] },
  });
}
