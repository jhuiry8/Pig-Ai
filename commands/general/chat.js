const { SlashCommandBuilder } = require('discord.js');
const ai = require('../../utils/ai');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('chat')
        .setDescription('和豬腦 AI 聊天')
        .addStringOption(option =>
            option.setName('message')
                .setDescription('你想對豬腦說什麼？')
                .setRequired(true)),
    async execute(interaction) {
        if (!ai.isReady()) return interaction.reply(ai.NOT_READY);

        await interaction.deferReply();
        try {
            const [first, ...rest] = ai.splitForDiscord(await ai.ask(interaction.options.getString('message')));
            await interaction.editReply(first);
            for (const chunk of rest) await interaction.followUp(chunk);
        } catch (error) {
            console.error('Gemini API Error:', error);
            await interaction.editReply('豬腦當機了，等下再吵我。');
        }
    },
};
