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
  if (b.refused) {
    console.log(`[filter] Block #${id} lift REFUSED for ${interaction.user.id} (${b.reason})`);
    return interaction.reply({ content: `Block #${id} is a child-abuse block (${b.reason}) — those can't be lifted from Discord.`, flags: 64 });
  }
  console.log(`[filter] Block #${id} lifted by ${interaction.user.id} (${b.reason}) — hash allowlisted`);
  await interaction.reply({
    content: `lifted Block #${id} (${b.detail || b.reason}). that image is cleared for good: the nudity check skips it from now on `
      + `(the text check still runs). it gets saved next time someone posts it.`,
    flags: 64,
  });
}
