// /greenbans — v2.5.0. Lists the ban list (newest first).
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { isAdmin } from '../shared/constants.js';
import { listBans } from '../../filter/filterDb.js';

export const data = new SlashCommandBuilder()
  .setName('greenbans')
  .setDescription('Show who greenbot is ignoring.')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers);

export async function execute(interaction) {
  if (!isAdmin(interaction.user.id)) return interaction.reply({ content: 'no.', flags: 64 });
  const rows = listBans();
  if (!rows.length) return interaction.reply({ content: 'nobody is greenbanned.', flags: 64 });
  const lines = rows.slice(0, 40).map(r =>
    `<@${r.user_id}> \`${r.user_id}\` — ${r.added_by === 'auto' ? 'auto' : r.added_by ? `by <@${r.added_by}>` : '?'}, <t:${Math.floor(r.added_at / 1000)}:R>${r.reason ? ` — ${r.reason.slice(0, 80)}` : ''}`);
  const more = rows.length > 40 ? `\n…and ${rows.length - 40} more` : '';
  await interaction.reply({ content: `**${rows.length} greenbanned**\n${lines.join('\n')}${more}`.slice(0, 1990), flags: 64, allowedMentions: { parse: [] } });
}
