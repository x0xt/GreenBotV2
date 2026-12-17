// /greenunblock id:<n> — v2.5.1. Lifts a false filter block named by its report number (Block #n).
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { isAdmin } from '../shared/constants.js';
import { liftBlock } from '../../filter/filterDb.js';

export const data = new SlashCommandBuilder()
  .setName('greenunblock')
  .setDescription('Lift a false image-filter block by its Block # number.')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .addIntegerOption(o => o.setName('id').setDescription('The Block # from the filter report').setRequired(true).setMinValue(1));

export async function execute(interaction) {
  if (!isAdmin(interaction.user.id)) return interaction.reply({ content: 'no.', flags: 64 });
  const id = interaction.options.getInteger('id', true);
  const b = liftBlock(id);
  if (!b) return interaction.reply({ content: `no Block #${id}.`, flags: 64 });
  console.log(`[filter] Block #${id} lifted by ${interaction.user.id} (${b.reason})`);
  await interaction.reply({
    content: `lifted Block #${id} (${b.detail || b.reason}). that image can be saved again next time someone posts it.`,
    flags: 64,
  });
}
