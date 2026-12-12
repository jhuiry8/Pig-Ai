require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, Partials, Events, MessageFlags } = require('discord.js');
const ai = require('./utils/ai');

if (!process.env.DISCORD_TOKEN) {
    console.error('缺少 DISCORD_TOKEN，請先照 .env.example 建立 .env。');
    process.exit(1);
}

const client = new Client({ 
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel]
});

client.commands = new Collection();
const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);

for (const folder of commandFolders) {
    const commandsPath = path.join(foldersPath, folder);
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = require(filePath);
        if ('data' in command && 'execute' in command) {
            client.commands.set(command.data.name, command);
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    }
}

client.once(Events.ClientReady, c => {
    console.log(`Logged in as ${c.user.tag}!`);
    client.user.setActivity("升級為超強豬腦中", { type: 0 }); // 0 is Playing
});

client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) {
        return interaction.reply({ content: '豬腦只在伺服器裡工作，私訊不行喔。', flags: MessageFlags.Ephemeral });
    }

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
        console.error(`No command matching ${interaction.commandName} was found.`);
        return;
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error(error);
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp({ content: '執行指令時發生錯誤！', flags: MessageFlags.Ephemeral }).catch(() => {});
        } else {
            await interaction.reply({ content: '執行指令時發生錯誤！', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    }
});

// AI 自由聊天 (當有人標記機器人時觸發)
client.on(Events.MessageCreate, async message => {
    if (message.author.bot || !message.mentions.users.has(client.user.id)) return;

    if (!ai.isReady()) return message.reply(ai.NOT_READY);

    const userMessage = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
    if (!userMessage) return message.reply('幹嘛？');

    try {
        await message.channel.sendTyping();
        const [first, ...rest] = ai.splitForDiscord(await ai.ask(userMessage));
        await message.reply(first);
        for (const chunk of rest) await message.channel.send(chunk);
    } catch (error) {
        console.error('Gemini API Error:', error);
        await message.reply('豬腦當機了，等下再吵我。').catch(() => {});
    }
});

process.on('unhandledRejection', error => console.error('Unhandled promise rejection:', error));

client.login(process.env.DISCORD_TOKEN);
