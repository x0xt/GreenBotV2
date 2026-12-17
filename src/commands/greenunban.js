// /greenunban <user> — v2.5.0. Lifts a /greenban (purged images stay gone and hash-blocked).
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { isAdmin } from '../shared/constants.js';
import { unbanUser } from '../../filter/filterDb.js';

export const data = new SlashCommandBuilder()
  .setName('greenunban')
  .setDescription('Lift a greenban.')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .addUserOption(o => o.setName('user').setDescription('Who to unban').setRequired(true));

export async function execute(interaction) {
  if (!isAdmin(interaction.user.id)) return interaction.reply({ content: 'no.', flags: 64 });
  const user = interaction.options.getUser('user', true);
  const removed = unbanUser(user.id);
  await interaction.reply({ content: removed ? `unbanned ${user}.` : `${user} wasn't greenbanned.`, flags: 64, allowedMentions: { parse: [] } });
}
